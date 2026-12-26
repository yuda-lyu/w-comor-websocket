//關閉途中之重入、關閉前後之通知: 伺服器端以真實WebSocket連線(只連127.0.0.1), 使用者端以替身連線控制先後
//規則帳本: sgud/rule/rulebook.md
import assert from 'assert/strict'
import { openWs, makeMirror, funcsReply, settle, waitUntil, yieldLoop } from './tools/comorWsTools.mjs'
import { defer, closeAll, lib, client } from './tools/comorWsLib.mjs'


describe('api-close-reentry', function() {
    this.timeout(60000)

    afterEach(closeAll)


    describe('伺服器端: 於onClientChange內呼叫close', function() {

        it('關閉途中之各次通知皆再呼叫close者, 各次皆得同一個Promise而完成, 最後一次通知為空陣列, 埠已釋放', async function() {
            let ns = []
            let inner = []
            let on = false
            let l = await lib({
                onClientChange: (clients) => {
                    ns.push(clients.length)
                    if (on) {
                        inner.push(l.close())
                    }
                },
            })
            for (let i = 0; i < 2; i++) {
                let c = await openWs(l.port, 'u')
                defer(() => c.close())
            }
            assert.deepEqual(ns, [1, 2])
            on = true
            let p = l.close()
            assert.equal(await p, undefined)
            assert.deepEqual(ns, [1, 2, 1, 0])
            assert.deepEqual(inner.map((v) => v === p), [true, true])
            assert.equal(l.close(), p)
            await assert.rejects(openWs(l.port, 'u'), { code: 'ECONNREFUSED' })
        })

        it('於連線之通知內關閉者, 最後一次通知為空陣列, 該連線中斷而其請求(取得名單)不處理', async function() {
            let ns = []
            let asked = 0
            let p = null
            let l = await lib({
                filterFuncs: (token, funcs) => {
                    asked++
                    return funcs
                },
                onClientChange: (clients) => {
                    ns.push(clients.length)
                    p = l.close()
                },
            })
            let { pm, c } = await client(l.url)
            await waitUntil(() => p !== null, 'notified')
            assert.equal(await p, undefined)
            assert.equal(l.close(), p)
            await waitUntil(() => c.close === 1, 'disconnected')
            await pm.close()
            assert.equal((await Promise.race([pm.then(() => 'settled'), yieldLoop().then(() => 'pending')])), 'pending')
            assert.deepEqual([ns, asked], [[1, 0], 0])
        })

    })


    describe('使用者端: 以替身連線控制先後', function() {
        let mirror = null

        before(async function() {
            mirror = await makeMirror('close-reentry')
        })

        after(function() {
            mirror.remove()
        })

        //manual, 以替身連線建立使用者端並驅動至已送出取名單之要求, 回傳{ pm, c, ws, opt, ask }: c為各回呼之次數與收到之錯誤, ask為該要求
        function manual() {
            globalThis.__cwStubPlan = { calls: 0, kinds: ['manual'] }
            let c = { open: 0, close: 0, reconn: 0, errors: [] }
            let pm = new mirror.Client({
                url: 'ws://127.0.0.1:1',
                token: 'u',
                open: () => c.open++,
                close: () => c.close++,
                reconn: () => c.reconn++,
                error: (err) => c.errors.push(err),
            })
            let { ws, opt } = globalThis.__cwStubPlan.last
            defer(async function() {
                let p = pm.close()
                ws.readyState = 3
                opt.close(1000, '')
                await p
            })
            ws.readyState = 1
            opt.open()
            assert.deepEqual(ws.sent.map((m) => m.func), ['getFuncs'])
            return { pm, c, ws, opt, ask: ws.sent[0] }
        }

        //stateOf, 讓出事件迴圈後該Promise之狀態
        async function stateOf(pm) {
            let state = 'pending'
            pm.then(() => {
                state = 'resolved'
            }, () => {
                state = 'rejected'
            })
            await yieldLoop()
            return state
        }

        it('關閉途中重入者得同一個Promise而完成, 底層連線恰關閉一次', async function() {
            let { pm, c, ws, opt, ask } = manual()
            opt.message(funcsReply(ask, []))
            await pm
            let inner = []
            let close = ws.close
            ws.close = function() {
                close.call(ws)
                inner.push(pm.close())
            }
            let p = pm.close()
            assert.deepEqual(inner.map((v) => v === p), [true])
            assert.equal(await stateOf(p), 'pending')
            ws.readyState = 3
            opt.close(1000, '')
            assert.equal((await settle(p, 1000)).state, 'resolved')
            assert.equal(pm.close(), p)
            assert.deepEqual(ws.log, ['close'])
            assert.deepEqual(c, { open: 1, close: 0, reconn: 0, errors: [] })
        })

        let rows = [
            ['取名單失敗(reject)之回覆', (ask) => JSON.stringify({ _id: ask._id, output: { err: 'x' }, reject: true })],
            ['不是名單之回覆', (ask) => JSON.stringify({ _id: ask._id, output: { sys: 'sys', funcs: 'abc' } })],
            ['名單', (ask) => funcsReply(ask, ['f'])],
        ]
        for (let [name, getMsg] of rows) {
            it(`${name}送達後隨即關閉: 不通知opt.error, 建構之Promise維持不落定`, async function() {
                let { pm, c, opt, ask } = manual()
                opt.message(getMsg(ask))
                pm.close()
                assert.equal(await stateOf(pm), 'pending')
                assert.deepEqual(c, { open: 1, close: 0, reconn: 0, errors: [] })
            })
        }

        it('對照: 未關閉者, 取名單失敗之回覆與不是名單之回覆各通知opt.error恰一次, 名單則使建構之Promise落定', async function() {
            let got = []
            for (let [, getMsg] of rows) {
                let { pm, c, opt, ask } = manual()
                opt.message(getMsg(ask))
                got.push([await stateOf(pm), c.errors.map((err) => `${err.code} ${err.message}`)])
            }
            assert.deepEqual(got, [['pending', ['W_COMOR_REMOTE_ERROR x']], ['pending', ['W_COMOR_REMOTE_ERROR unknown error']], ['resolved', []]])
        })

    })

})
