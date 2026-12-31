//api層: 本套件使用者端之關閉、opt.url之收拒、取得函數名單失敗之通知、被拒之呼叫與錯誤訊息
//案名前綴對應規則帳本(sgud/rule/rulebook_client.md): 〈C1〉連線設定 〈C2〉呼叫必落定 〈C5〉回呼與名單失敗之通知 〈C6〉與本套件伺服器之端對端 〈C7〉關閉
import assert from 'assert/strict'
import {
    loadClient, serve, startMute, closeFixtures, reply, funcsReply, makeMirror, startPool, killAll, freePort,
    wait, waitUntil, watchUnhandled, spyEvem, spyHttpRequest, spyPendings, trackReconn, settle
} from './tools/comorWsTools.mjs'


let Client = null
let guard = null


//open, 建立使用者端; calls依序記錄四個回呼(名稱與引數), st為建構所回傳Promise之狀態; on可另給各回呼之動作
function open(C, opt = {}, on = {}) {
    let calls = []
    let o = { token: 'usr' }
    for (let k of ['open', 'close', 'error', 'reconn']) {
        o[k] = function(...args) {
            calls.push([k, args[0]])
            if (on[k]) {
                on[k]()
            }
        }
    }
    Object.defineProperties(o, Object.getOwnPropertyDescriptors(opt))
    let pm = new C(o)
    let u = {
        pm,
        calls,
        st: 'pending',
        count: function(name) {
            return calls.filter(function(v) {
                return v[0] === name
            }).length
        },
        errors: function() {
            return calls.filter(function(v) {
                return v[0] === 'error'
            }).map(function(v) {
                return v[1]
            })
        },
    }
    pm.then(function(wo) {
        u.st = 'resolved'
        u.wo = wo
    }, function(err) {
        u.st = 'rejected'
        u.err = err
    })
    return u
}


//ready, 等取得函數
async function ready(u) {
    await waitUntil(function() {
        return u.st !== 'pending'
    }, 'main promise settled')
    assert.equal(u.st, 'resolved')
    return u.wo
}


//checkErr, 呼叫以帶指定code與訊息之Error拒絕, 且無對端之錯誤名稱與代碼
async function checkErr(p, code, message) {
    let st = await settle(p, 5000)
    assert.equal(st.state, 'rejected')
    assert.ok(st.error instanceof Error)
    assert.equal(st.error.code, code)
    assert.equal(st.error.message, message)
    assert.equal('remoteName' in st.error, false)
    assert.equal('remoteCode' in st.error, false)
}


describe('api-client-close', function() {
    this.timeout(30000)
    let uw = null
    let leaks = []

    before(async function() {
        Client = await loadClient()
        guard = trackReconn()
    })

    after(async function() {
        guard.restore()
        await killAll()
        assert.deepEqual(leaks, [], 'unhandled rejections found in these cases')
    })

    beforeEach(function() {
        guard.begin()
        uw = watchUnhandled()
    })

    afterEach(async function() {
        await guard.endTest()
        await closeFixtures()
        if (await uw.stop() > 0) {
            leaks.push(this.currentTest.title)
        }
    })


    describe('〈C7〉close()之各時點', function() {

        //各時點之情境同時進行, 於close()完成後再觀察1.3秒(逾過1秒之重連間隔), 其間不得有任何握手、計時器與回呼
        //act回傳{ u, attempts(), close(可省; 已於回呼內呼叫者之Promise) }; range為close()完成之時間範圍(毫秒)
        let refused = async function() {
            return { url: `ws://127.0.0.1:${await freePort()}` }
        }
        let scenes = {
            '已連線': {
                range: [0, 1500],
                main: 'resolved',
                act: async function() {
                    let f = await serve({ hang: function() {} })
                    let u = open(Client, { url: f.url })
                    await ready(u)
                    return { u, attempts: () => f.attempts }
                }
            },
            '建立連線中': {
                range: [0, 1500],
                main: 'pending',
                act: async function() {
                    let f = await serve({})
                    f.hold = true
                    let u = open(Client, { url: f.url })
                    await waitUntil(() => f.attempts === 1, 'handshake arrived')
                    return { u, attempts: () => f.attempts }
                }
            },
            '等待重連': {
                range: [0, 900],
                main: 'resolved',
                act: async function() {
                    let f = await serve({})
                    let u = open(Client, { url: f.url })
                    await ready(u)
                    f.terminateAll()
                    await waitUntil(() => u.count('close') === 1, 'connection closed')
                    return { u, attempts: () => f.attempts }
                }
            },
            '首次連線失敗後': {
                range: [0, 900],
                main: 'pending',
                act: async function() {
                    let u = open(Client, await refused())
                    await waitUntil(() => u.count('close') === 1, 'first connection failed')
                    return { u, attempts: () => 0 }
                }
            },
            '於opt.close回呼內': {
                range: [0, 900],
                main: 'resolved',
                act: async function() {
                    let f = await serve({})
                    let p = null
                    let u = open(Client, { url: f.url }, {
                        close: () => {
                            p = u.pm.close()
                        }
                    })
                    await ready(u)
                    f.terminateAll()
                    await waitUntil(() => p !== null, 'closed in the callback')
                    return { u, attempts: () => f.attempts, close: p }
                }
            },
            '於opt.error回呼內(首次連線失敗)': {
                range: [0, 1500],
                main: 'pending',
                act: async function() {
                    let p = null
                    let u = open(Client, await refused(), {
                        error: () => {
                            p = u.pm.close()
                        }
                    })
                    await waitUntil(() => p !== null, 'closed in the callback')
                    return { u, attempts: () => 0, close: p }
                }
            },
            '於opt.open回呼內': {
                range: [0, 1500],
                main: 'pending',
                act: async function() {
                    let f = await serve({})
                    let p = null
                    let u = open(Client, { url: f.url }, {
                        open: () => {
                            p = u.pm.close()
                        }
                    })
                    await waitUntil(() => p !== null, 'closed in the callback')
                    return { u, attempts: () => f.attempts, close: p }
                }
            },
            '於opt.reconn回呼內': {
                range: [0, 900],
                main: 'resolved',
                act: async function() {
                    let f = await serve({})
                    let p = null
                    let u = open(Client, { url: f.url }, {
                        reconn: () => {
                            p = u.pm.close()
                        }
                    })
                    await ready(u)
                    f.terminateAll()
                    await waitUntil(() => p !== null, 'closed in the callback')
                    return { u, attempts: () => f.attempts, close: p }
                }
            },
            'opt無效而已reject': {
                range: [0, 900],
                main: 'rejected',
                act: async function() {
                    let u = open(Client, { url: '' })
                    await waitUntil(() => u.st === 'rejected', 'rejected')
                    return { u, attempts: () => 0 }
                }
            },
            '網址無法建立連線而已reject': {
                range: [0, 900],
                main: 'rejected',
                act: async function() {
                    let u = open(Client, { url: 'not a url' })
                    await waitUntil(() => u.st === 'rejected', 'rejected')
                    return { u, attempts: () => 0 }
                }
            },
            '伺服器不回關閉框': {
                range: [1900, 4000],
                main: 'pending',
                act: async function() {
                    let f = await startMute()
                    let u = open(Client, { url: f.url })
                    await waitUntil(() => u.count('open') === 1, 'connected')
                    return { u, attempts: f.attempts }
                }
            },
        }
        let results = {}
        let pendingTimers = null

        before(async function() {
            guard.begin()
            await Promise.all(Object.keys(scenes).map(async function(name) {
                let r = results[name] = {}
                try {
                    let { u, attempts, close } = await scenes[name].act()
                    let t0 = Date.now()
                    let p = close || u.pm.close()
                    r.same = p === u.pm.close()
                    r.isPromise = p instanceof Promise
                    r.value = await p
                    r.ms = Date.now() - t0
                    r.again = p === u.pm.close()
                    let n = [attempts(), u.calls.length]
                    r.st = u.st
                    await wait(1300)
                    r.later = [attempts() - n[0], u.calls.length - n[1]]
                    r.stLater = u.st
                }
                catch (err) {
                    r.failed = err
                }
            }))
            pendingTimers = guard.pending()
            await guard.endTest()
            await closeFixtures()
        })

        for (let name of Object.keys(scenes)) {
            it(`${name}: close()如期resolve, 重複呼叫為同一個Promise, 其後1.3秒內0次握手、0次回呼, 建構之Promise維持原狀態`, function() {
                let r = results[name]
                assert.equal(r.failed, undefined)
                let { range, main } = scenes[name]
                assert.ok(r.ms >= range[0] && r.ms < range[1], `resolved in ${r.ms}ms`)
                assert.deepEqual([r.isPromise, r.same, r.again, r.value], [true, true, true, undefined])
                assert.deepEqual(r.later, [0, 0], 'no handshake and no callback afterwards')
                assert.deepEqual([r.st, r.stLater], [main, main])
            })
        }

        it('各時點之close()完成後: 殘留之計時器為0個', function() {
            assert.equal(pendingTimers, 0)
        })
    })


    describe('〈C7〉呼叫與close()', function() {

        it('等待回覆中之呼叫與關閉後之呼叫: 皆以W_COMOR_CLOSED拒絕, 不送出, 不殘留登記與監聽; .then()所回傳者不帶close', async function() {
            let sp = spyEvem()
            let pend = spyPendings()
            try {
                let f = await serve({ hang: function() {} })
                let u = open(Client, { url: f.url })
                let wo = await ready(u)
                assert.equal(u.pm.then(function() {}).close, undefined)
                let ps = [wo.hang(1), wo.hang(2)]
                await waitUntil(() => f.callsOf('hang').length === 2, 'calls sent')
                let p = u.pm.close()
                await Promise.all(ps.map((v) => checkErr(v, 'W_COMOR_CLOSED', 'client is closed before getting the reply'))) //兩筆同時被拒絕, 須同時接住
                await checkErr(wo.hang(3), 'W_COMOR_CLOSED', 'client is closed, can not call: hang')
                await p
                await checkErr(wo.hang(4), 'W_COMOR_CLOSED', 'client is closed, can not call: hang')
                assert.equal(f.callsOf('hang').length, 2)
                assert.deepEqual(sp.leftover(), [])
                for (let m of f.msgs) {
                    assert.equal(pend.has(m._id), false)
                }
                assert.deepEqual(u.calls.map((v) => v[0]), ['open'])
            }
            finally {
                sp.restore()
                pend.restore()
            }
        })

        //序列化時輸入之程式碼先呼叫close(): 本次呼叫其時尚未登記, 不會由close()拒絕
        let closings = [
            ['toJSON', (close) => ({
                toJSON: () => {
                    close()
                    return 1
                },
            })],
            ['存取器', (close) => ({
                get a() {
                    close()
                    return 1
                },
            })],
            ['toJSON(關閉後拋錯)', (close) => ({
                toJSON: () => {
                    close()
                    throw new Error('SECRET-INPUT')
                },
            })],
        ]
        for (let [name, mk] of closings) {
            it(`輸入之${name}於序列化時呼叫close(): 該次呼叫以W_COMOR_CLOSED拒絕, 不送出, 不殘留監聽, close()照常完成`, async function() {
                let sp = spyEvem()
                try {
                    let f = await serve({ f: function() {} })
                    let u = open(Client, { url: f.url })
                    let wo = await ready(u)
                    let p = null
                    await checkErr(wo.f(mk(() => {
                        p = u.pm.close()
                    })), 'W_COMOR_CLOSED', 'client is closed, can not call: f')
                    assert.equal((await settle(p, 3000)).state, 'resolved')
                    assert.equal(f.callsOf('f').length, 0)
                    assert.deepEqual(sp.leftover(), [])
                    assert.deepEqual(u.calls.map((v) => v[0]), ['open'])
                }
                finally {
                    sp.restore()
                }
            })
        }
    })


    describe('〈C7〉以替身連線驗關閉之細節', function() {
        let mirror = null

        before(async function() {
            mirror = await makeMirror('c7-close')
        })

        after(function() {
            mirror.remove()
        })

        //manual, 以替身連線建立使用者端, last為{ ws, opt }: 由測試自行驅動下層之事件
        function manual(kind = 'manual', extra = {}, on = {}) {
            globalThis.__cwStubPlan = Object.assign({ calls: 0, kinds: [kind] }, extra)
            let u = open(mirror.Client, { url: 'ws://127.0.0.1:1' }, on)
            return Object.assign(u, globalThis.__cwStubPlan.last, { plan: globalThis.__cwStubPlan })
        }

        //connect, 驅動至已取得函數f
        async function connect(u) {
            u.ws.readyState = 1
            u.opt.open()
            assert.deepEqual(u.ws.sent.map((m) => m.func), ['getFuncs'])
            u.opt.message(funcsReply(u.ws.sent[0], ['f']))
            return ready(u)
        }

        it('連線正常關閉: 於close事件即完成並清除計時器, 不強制中斷', async function() {
            let u = manual()
            await connect(u)
            let p = u.pm.close()
            assert.equal(guard.pending(), 1, 'one timer for the limit')
            assert.deepEqual(u.ws.log, ['close'])
            u.ws.readyState = 3
            u.opt.close(1000, '')
            assert.equal((await settle(p, 1000)).state, 'resolved')
            assert.equal(guard.pending(), 0)
            assert.deepEqual(u.ws.log, ['close'])
            assert.deepEqual(u.calls.map((v) => v[0]), ['open'])
        })

        it('等不到close事件: 2秒後有terminate者強制中斷, 無terminate者(瀏覽器)直接完成; 其後遲到之事件皆不呼叫回呼', async function() {
            let us = [manual(), manual('browser')]
            for (let u of us) {
                await connect(u)
            }
            let t0 = Date.now()
            for (let st of await Promise.all(us.map((u) => settle(u.pm.close(), 5000)))) {
                assert.equal(st.state, 'resolved')
            }
            assert.ok(Date.now() - t0 >= 1900)
            assert.deepEqual(us.map((u) => u.ws.log), [['close', 'terminate'], ['close']])
            for (let u of us) {
                let n = u.ws.sent.length
                u.opt.open()
                u.opt.error(new Error('late'))
                u.opt.close(1006, '')
                assert.deepEqual(u.calls.map((v) => v[0]), ['open'])
                assert.equal(u.ws.sent.length, n, 'nothing is sent')
            }
            assert.equal(guard.pending(), 0)
        })

        it('尚未連線即關閉: 其後之open不要求名單, 其後之名單不使建構之Promise落定', async function() {
            let u = manual()
            u.pm.close()
            u.ws.readyState = 1
            u.opt.open()
            assert.deepEqual(u.ws.sent, [])
            u.opt.message(funcsReply({ token: 'usr', _id: 'x', func: 'getFuncs' }, ['f']))
            await wait(20)
            assert.equal(u.st, 'pending')
            assert.deepEqual(u.calls, [])
            u.opt.close(1006, '')
        })

        it('連線已為關閉狀態: 立即完成且不呼叫連線之方法, 其後之close事件(瀏覽器於error之後才發)不拋錯亦不通知', async function() {
            let p = null
            let u = manual('browser', {}, {
                error: () => {
                    p = u.pm.close()
                }
            })
            u.ws.readyState = 3
            u.opt.error(new Error('connect failed'))
            assert.equal((await settle(p, 500)).state, 'resolved')
            u.opt.close(1006, '')
            assert.deepEqual(u.ws.log, [])
            assert.deepEqual(u.calls.map((v) => v[0]), ['error'])
            assert.equal(guard.pending(), 0)
        })

        it('等待重連時關閉: 重連之計時器隨即清除, 立即完成, 其後不再連線亦不通知', async function() {
            let u = manual()
            await connect(u)
            u.ws.readyState = 3
            u.opt.close(1006, '')
            assert.equal(guard.pending(), 1, 'one timer for the reconnection')
            let p = u.pm.close()
            assert.equal(guard.pending(), 0)
            assert.equal((await settle(p, 500)).state, 'resolved')
            assert.deepEqual(u.ws.log, [])
            assert.equal(u.plan.calls, 1, 'no further connection')
            assert.deepEqual(u.calls.map((v) => v[0]), ['open', 'close'])
        })

        it('送出途中呼叫close(): 該呼叫以W_COMOR_CLOSED拒絕, 送出之回呼其後回報之錯誤不通知opt.error', async function() {
            let u = manual()
            let wo = await connect(u)
            u.plan.sendErr = true
            let p = wo.f(1)
            u.pm.close()
            await checkErr(p, 'W_COMOR_CLOSED', 'client is closed before getting the reply')
            await wait(20)
            assert.deepEqual(u.errors(), [])
            u.opt.close(1000, '')
        })

        it('對照: 未關閉時送出之回呼回報錯誤, 該呼叫以W_COMOR_DISCONNECTED拒絕且opt.error收到原錯誤', async function() {
            let u = manual()
            let wo = await connect(u)
            u.plan.sendErr = true
            await checkErr(wo.f(1), 'W_COMOR_DISCONNECTED', 'can not send: f')
            await waitUntil(() => u.count('error') === 1, 'opt.error')
            assert.equal(u.errors()[0].message, 'write failed')
        })
    })


    describe('〈C1〉opt.url給了而無效', function() {
        let bads = [
            ['空字串', ''], ['0', 0], ['123', 123], ['true', true], ['物件', {}], ['陣列', []], ['函數', function() {}], ['Symbol', Symbol('s')],
            // eslint-disable-next-line no-new-wrappers
            ['包裝字串', new String('ws://localhost:8080')],
        ].map(function([name, value]) {
            return [name, { value, enumerable: true }]
        })
        bads.push(['存取器拋錯', {
            enumerable: true,
            get: function() {
                throw new Error('SECRET-URL')
            }
        }])

        for (let [name, desc] of bads) {
            it(`url為${name}: 以固定訊息reject, 0次連線嘗試、0個計時器、0次回呼, close()可呼叫`, async function() {
                let f = await serve({})
                let spy = spyHttpRequest(f.port) //預設埠8080
                try {
                    let u = open(Client, Object.defineProperty({}, 'url', desc))
                    assert.equal(spy.calls.length, 0, 'no connection attempt at construction')
                    assert.equal(guard.pending(), 0)
                    let st = await settle(u.pm, 2000)
                    assert.equal(st.state, 'rejected')
                    assert.equal(st.error.message, 'invalid opt.url: must be a non-empty string')
                    assert.equal((await settle(u.pm.close(), 500)).state, 'resolved')
                    await wait(50)
                    assert.equal(spy.calls.length, 0)
                    assert.equal(guard.pending(), 0)
                    assert.deepEqual(u.calls, [])
                }
                finally {
                    spy.restore()
                }
            })
        }

        it('token含NUL可用(握手與每則訊息皆帶原值), 含孤立之代理碼元不可用', async function() {
            let f = await serve({
                f: function(wsc, msg) {
                    reply(wsc, msg, { output: msg.token })
                }
            })
            let token = 'a\u0000b'
            let wo = await ready(open(Client, { url: f.url, token }))
            assert.equal(await wo.f(1), token)
            assert.equal(f.requests[0], '/?token=a%00b')
            let st = await settle(new Client({ url: f.url, token: `a${String.fromCharCode(0xDC00)}` }), 2000)
            assert.equal(st.error.message, 'invalid opt.token: must be a non-empty well-formed string')
        })

        it('token與url皆無效: 為token之訊息', async function() {
            let st = await settle(new Client({ url: '', token: '' }), 2000)
            assert.equal(st.error.message, 'invalid opt.token: must be a non-empty well-formed string')
        })

        it('url為undefined與null: 視為未給, 連往預設之localhost:8080(以攔截器改連夾具)', async function() {
            let f = await serve({})
            let spy = spyHttpRequest(f.port)
            try {
                for (let url of [undefined, null]) {
                    await ready(open(Client, { url }))
                }
                assert.deepEqual(spy.calls.map((c) => [c.host, c.port]), [['localhost', 8080], ['localhost', 8080]])
            }
            finally {
                spy.restore()
            }
        })
    })


    describe('〈C2〉對端之錯誤與無法序列化之輸入', function() {

        it('對端之output.err各種形狀 × name與code之有、無、null: 皆以W_COMOR_REMOTE_ERROR拒絕, 訊息恆非空, 缺少者不帶remoteName與remoteCode, 不殘留登記', async function() {
            let outs = [
                [{ err: 'text' }, 'text'], [{ err: 5 }, '5'], [{ err: true }, 'true'],
                [{ err: '' }, 'unknown error'], [{}, 'unknown error'], [{ err: null }, 'unknown error'],
                [{ err: { a: 1 } }, '{"a":1}'], [{ err: ['a', 'b'] }, '["a","b"]'], [{ err: {} }, '{}'], [{ err: [] }, '[]'],
                [{ err: { message: 'm' } }, 'm'], [{ err: { message: '' } }, 'unknown error'], [{ err: { toString: 5 } }, '{"toString":5}'],
            ]
            let marks = [[{}, {}], [{ name: 'N', code: 'E1' }, { remoteName: 'N', remoteCode: 'E1' }], [{ name: null, code: null }, { remoteName: null, remoteCode: null }], [{ code: 0 }, { remoteCode: 0 }]]
            let rows = outs.flatMap(([o, message]) => marks.map(([m, extra]) => [Object.assign({}, o, m), message, extra]))
            rows.push([null, 'unknown error', {}], [undefined, 'unknown error', {}])
            let sp = spyEvem()
            let pend = spyPendings()
            try {
                let f = await serve({
                    f: function(wsc, msg) {
                        reply(wsc, msg, { output: rows[msg.input][0], reject: true })
                    },
                })
                let wo = await ready(open(Client, { url: f.url }))
                let sts = await Promise.all(rows.map((r, i) => settle(wo.f(i))))
                sts.forEach(function(st, i) {
                    let [out, message, extra] = rows[i]
                    let e = st.error
                    assert.equal(st.state, 'rejected')
                    assert.deepEqual([e.code, e.message], ['W_COMOR_REMOTE_ERROR', message], JSON.stringify(out))
                    let got = {}
                    for (let k of ['remoteName', 'remoteCode']) {
                        if (k in e) {
                            got[k] = e[k]
                        }
                    }
                    assert.deepEqual(got, extra, JSON.stringify(out))
                })
                assert.deepEqual(sp.leftover(), [])
                for (let m of f.msgs) {
                    assert.equal(pend.has(m._id), false)
                }
            }
            finally {
                sp.restore()
                pend.restore()
            }
        })

        it('輸入為BigInt、循環參照、toJSON拋錯: 以固定訊息拒絕, 不含輸入之屬性名與所拋之訊息, 不送出', async function() {
            let f = await serve({ f: function() {} })
            let wo = await ready(open(Client, { url: f.url }))
            let circ = { SECRETPROP: {} }
            circ.SECRETPROP.SECRETBACK = circ
            let inputs = [{ SECRETPROP: 1n }, circ, {
                toJSON() {
                    throw new Error('SECRET-INPUT')
                }
            }]
            for (let input of inputs) {
                await checkErr(wo.f(input), 'W_COMOR_INVALID_INPUT', 'can not serialize input')
            }
            assert.equal(f.callsOf('f').length, 0)
        })

        it('沒有reject旗標之{ err: … }: 照舊resolve', async function() {
            let f = await serve({
                f: function(wsc, msg) {
                    reply(wsc, msg, { output: { err: 'can not find function' } })
                },
            })
            let wo = await ready(open(Client, { url: f.url }))
            assert.deepEqual(await wo.f(1), { err: 'can not find function' })
        })
    })


    describe('〈C5〉取得函數名單失敗: 每條連線通知opt.error恰一次, 建構之Promise不落定', function() {

        //fixture, 以夾具回覆名單: output為undefined者不回覆
        function listOf(output) {
            return function(wsc, msg) {
                if (output !== undefined) {
                    reply(wsc, msg, { output })
                }
            }
        }

        //checkOne, 通知恰一次且為指定訊息, 建構之Promise未落定, 連線未中斷
        async function checkOne(u, message) {
            await waitUntil(() => u.count('error') >= 1, 'opt.error')
            await wait(100)
            assert.deepEqual(u.calls.map((v) => v[0]), ['open', 'error'])
            let [err] = u.errors()
            assert.ok(err instanceof Error)
            assert.deepEqual([err.code, err.message], ['W_COMOR_REMOTE_ERROR', message])
            assert.equal(u.st, 'pending')
        }

        let rows = [
            ['沒有旗標之{ err }(未升級之伺服器)', { err: 'can not authenticate token' }, 'can not authenticate token'],
            ['funcs不是陣列', { sys: 'sys', funcs: 'abc' }, 'unknown error'],
            ['沒有sys', { funcs: ['f'] }, 'unknown error'],
            ['null', null, 'unknown error'],
        ]
        for (let [name, output, message] of rows) {
            it(`回覆為${name}: 訊息為${message}`, async function() {
                let f = await serve({}, listOf(output))
                await checkOne(open(Client, { url: f.url }), message)
                assert.equal(f.callsOf('getFuncs').length, 1)
            })
        }

        it('等待名單時連線中斷: 0次(由opt.close得知)', async function() {
            let f = await serve({}, listOf(undefined))
            let u = open(Client, { url: f.url })
            await waitUntil(() => f.callsOf('getFuncs').length === 1, 'list requested')
            f.terminateAll()
            await waitUntil(() => u.count('close') === 1, 'closed')
            await wait(50)
            assert.deepEqual(u.calls.map((v) => v[0]), ['open', 'close'])
            assert.equal(u.st, 'pending')
        })

        it('等待名單時呼叫close(): 0次', async function() {
            let f = await serve({}, listOf(undefined))
            let u = open(Client, { url: f.url })
            await waitUntil(() => f.callsOf('getFuncs').length === 1, 'list requested')
            await u.pm.close()
            await wait(50)
            assert.deepEqual(u.calls.map((v) => v[0]), ['open'])
            assert.equal(u.st, 'pending')
        })

        it('正常名單: 0次', async function() {
            let f = await serve({ f: function() {} })
            let u = open(Client, { url: f.url })
            await ready(u)
            await wait(50)
            assert.deepEqual(u.calls.map((v) => v[0]), ['open'])
        })

        it('名單失敗後連線中斷: 約1秒後重連並重新取得, 每條連線各通知一次, 重連前不自行重新要求', async function() {
            let f = await serve({}, listOf({ err: 'x' }))
            let u = open(Client, { url: f.url })
            await waitUntil(() => u.count('error') === 1, 'first notice')
            await wait(100)
            assert.equal(f.callsOf('getFuncs').length, 1)
            f.terminateAll()
            await waitUntil(() => u.count('error') === 2, 'second notice')
            await wait(100)
            assert.deepEqual(u.calls.map((v) => v[0]), ['open', 'error', 'close', 'reconn', 'open', 'error'])
            assert.equal(f.callsOf('getFuncs').length, 2)
        })


        describe('〈C6〉與本套件伺服器', function() {
            let pool = null
            let srv = null

            before(async function() {
                pool = startPool()
                srv = await pool.boot({ extra: 'probe', opt: { checkTimeoutMs: 300 } })
            })

            after(async function() {
                assert.ok(pool.alive())
                await pool.quit()
            })

            function to(token) {
                return open(Client, { url: `ws://127.0.0.1:${srv.port}`, token })
            }

            it('握手通過而名單驗證不通過、filterFuncs拋錯、filterFuncs逾時: 各通知一次', async function() {
                await Promise.all([
                    checkOne(to('seq:tf'), 'can not authenticate token'),
                    checkOne(to('f:d:throw'), 'can not filter functions'),
                    checkOne(to('f:never'), 'can not filter functions'),
                ])
            })

            //連上之後才被拒: [token(各次之結果), 首次呼叫、第二次呼叫被拒之訊息]
            let refused = [
                ['token失效', 'seq:tttft', 'can not authenticate token'],
                ['名單縮減', 'fseq:aapa', 'can not find function'],
                ['取得名單失敗', 'fseq:aaxa', 'can not filter functions'],
            ]
            for (let [name, token, message] of refused) {
                it(`連上之後${name}: 該次呼叫以W_COMOR_REMOTE_ERROR拒絕, 函數未執行, 連線未中斷, 恢復後同一wo可再呼叫`, async function() {
                    let sp = spyEvem()
                    let pend = spyPendings()
                    try {
                        let u = to(token)
                        let wo = await ready(u)
                        await srv.sync()
                        let calls = srv.of('call').length
                        assert.equal(await wo.adm(null), 'ADMIN-RAN')
                        await checkErr(wo.adm(null), 'W_COMOR_REMOTE_ERROR', message)
                        await srv.sync()
                        assert.equal(srv.of('call').length - calls, 1)
                        assert.equal(await wo.adm(null), 'ADMIN-RAN')
                        assert.deepEqual(u.calls.map((v) => v[0]), ['open'])
                        assert.deepEqual(sp.leftover(), [])
                    }
                    finally {
                        sp.restore()
                        pend.restore()
                    }
                })
            }

            it('函數正常回傳{ err: … }: 照舊resolve', async function() {
                let wo = await ready(to('usr'))
                assert.deepEqual(await wo.retErr(null), { err: 'x' })
            })

            it('伺服器關閉後使用者端自行重連, 直到其close()被呼叫', async function() {
                let s = await pool.boot({})
                let u = open(Client, { url: `ws://127.0.0.1:${s.port}` })
                let wo = await ready(u)
                await s.closeServer()
                await waitUntil(() => u.count('reconn') === 1, 'reconnecting')
                await checkErr(wo.pub(null), 'W_COMOR_DISCONNECTED', 'client is disconnected, can not call: pub')
                await u.pm.close()
                await checkErr(wo.pub(null), 'W_COMOR_CLOSED', 'client is closed, can not call: pub')
            })
        })
    })

})
