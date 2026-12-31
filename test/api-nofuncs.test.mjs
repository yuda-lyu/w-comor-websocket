//api層: 尚未取得函數名單之使用者端: 取得名單失敗而沒有可用之opt.error時之警告, 與其間建構之Promise不落定
//案名前綴對應規則帳本(sgud/rule/rulebook_client.md): 〈C8〉連線永久終止時主Promise之落定 〈C9〉沒有可用之opt.error而取得名單失敗者之提示
import assert from 'assert/strict'
import WebSocket from 'ws'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import { loadClient, serve, startFixture, closeFixtures, reply, waitUntil, watchUnhandled, trackReconn, stillPending } from './tools/comorWsTools.mjs'


let TAG = 'w-comor-websocket WComorWebsocketClient'
let INFO = { fn: TAG, reason: 'invalid', key: 'error' }
let INVALID = [`[${TAG}] invalid opt.error: must be a function, using default none`, INFO]
let NO_LIST = [`[${TAG}] invalid opt.error: must be a function to receive why the function list can not be obtained, using default none`, INFO]
let MARK = 'MARK-remote-text' //放於對端之文字與token, 不得出現於警告


describe('api-nofuncs', function() {

    let Client = null
    let guard = null
    let got = []
    let un = null
    let pms = []

    before(async function() {
        Client = await loadClient()
        guard = trackReconn()
    })

    after(function() {
        guard.restore()
    })

    beforeEach(function() {
        guard.begin()
        getOptReader.resetWarned() //警告每行程一次, 各案前重設
        un = watchUnhandled()
    })

    afterEach(async function() {
        await Promise.all(pms.splice(0).map((pm) => pm.close()))
        await guard.endTest()
        await closeFixtures()
        getOptReader.resetWarned()
        assert.equal(await un.stop(), 0)
    })

    //open, 建立使用者端, 其後一併關閉
    function open(opt) {
        let pm = new Client(opt)
        pms.push(pm)
        return pm
    }

    //failTimes, 建立使用者端並取得名單失敗times次(每條連線一次, 中斷後1秒重連), 其間未落定
    async function failTimes(opt, times) {
        let f = await serve({}, (wsc, msg) => reply(wsc, msg, { output: { err: `${MARK}-${msg.token}` }, reject: true }))
        let pm = open({ url: f.url, token: MARK, ...opt })
        for (let i = 1; i <= times; i++) {
            await waitUntil(() => f.callsOf('getFuncs').length === i, `list requested ${i}`)
            assert.equal(await stillPending(pm, 100), true)
            if (i < times) {
                f.terminateAll()
            }
        }
        assert.equal(f.callsOf('getFuncs').length, times)
    }


    describe('〈C9〉取得名單失敗而沒有可用之opt.error: opt.debug為true時恰警告一次', function() {

        for (let times of [1, 3]) {
            for (let debug of [true, false, undefined, 'true']) {
                for (let [name, given, warns] of [
                    ['未給', {}, [NO_LIST]],
                    ['為undefined', { error: undefined }, [NO_LIST]],
                    ['給了而無效', { error: MARK }, [INVALID, NO_LIST]],
                ]) {
                    let expected = debug === true ? warns : []
                    it(`opt.debug為${JSON.stringify(debug)}, opt.error${name}, 失敗${times}次: 警告${expected.length}則`, async function() {
                        let logs = []
                        await failTimes({ debug, ...given, funLog: (...args) => logs.push(args) }, times)
                        assert.deepEqual(logs, expected)
                    })
                }
            }
            it(`對照: opt.debug為true而給了opt.error, 失敗${times}次: 只通知${times}次, 不警告`, async function() {
                let logs = []
                let errs = []
                await failTimes({ debug: true, error: (err) => errs.push(err.message), funLog: (...args) => logs.push(args) }, times)
                assert.deepEqual([logs, errs], [[], Array(times).fill(`${MARK}-${MARK}`)])
            })
        }

        it('未給opt.funLog者以console.warn輸出; 未開opt.debug者不輸出', async function() {
            let warn = console.warn
            let got = []
            console.warn = (...args) => got.push(args)
            try {
                await failTimes({ debug: true }, 2)
                assert.deepEqual(got, [[NO_LIST[0]]])
                getOptReader.resetWarned() //未重設者, 其後不輸出只因警告已給過一次
                await failTimes({}, 1)
            }
            finally {
                console.warn = warn
            }
            assert.deepEqual(got, [[NO_LIST[0]]])
        })

        //名單尚未取得之連線失敗亦為取得名單失敗(不論次數只警告一次)
        for (let [name, start] of [
            ['沒有伺服器', async () => 'ws://127.0.0.1:1'],
            ['握手被拒', async () => (await startFixture(() => {}, { verifyClient: () => false })).url],
        ]) {
            for (let [given, extra, warns] of [
                ['未給opt.error', {}, [NO_LIST]],
                ['opt.error無效', { error: MARK }, [INVALID, NO_LIST]],
                ['對照: 未給opt.error而未開opt.debug', { debug: false }, []],
            ]) {
                it(`連線失敗兩次, ${name}, ${given}: 警告${warns.length}則`, async function() {
                    let logs = []
                    let evs = []
                    let pm = open({ url: await start(), token: MARK, debug: true, open: () => evs.push('open'), close: () => evs.push('close'), funLog: (...args) => logs.push(args), ...extra })
                    await waitUntil(() => evs.length === 2, 'failed twice')
                    assert.deepEqual([logs, evs, await stillPending(pm, 50)], [warns, ['close', 'close'], true])
                })
            }
            it(`對照: 連線失敗兩次, ${name}, 給了opt.error: 只通知兩次, 不警告`, async function() {
                let logs = []
                let evs = []
                open({ url: await start(), debug: true, error: () => evs.push('error'), close: () => evs.push('close'), funLog: (...args) => logs.push(args) })
                await waitUntil(() => evs.length === 4, 'failed twice')
                assert.deepEqual([logs, evs], [[], ['error', 'close', 'error', 'close']])
            })
        }

        for (let [name, extra, warns, errs] of [
            ['未給opt.error: 警告1則', {}, [NO_LIST], []],
            ['對照: 給了opt.error: 只通知一次', { error: (err) => got.push(err.message) }, [], [MARK]],
        ]) {
            it(`要求名單而送出失敗, ${name}`, async function() {
                got = []
                let logs = []
                let f = await serve({}, () => {})
                let send = WebSocket.prototype.send
                let n = 0
                WebSocket.prototype.send = function(data, cb) {
                    if (typeof cb !== 'function' || !String(data).includes('getFuncs')) {
                        return send.apply(this, arguments)
                    }
                    n++
                    setImmediate(() => cb(new Error(MARK)))
                }
                try {
                    let pm = open({ url: f.url, debug: true, funLog: (...args) => logs.push(args), ...extra })
                    await waitUntil(() => n === 1, 'list requested')
                    assert.equal(await stillPending(pm, 50), true)
                }
                finally {
                    WebSocket.prototype.send = send
                }
                assert.deepEqual([logs, got, n], [warns, errs, 1])
            })
        }

        it('對照: 等待名單時只有中斷而沒有錯誤者由opt.close通知, 不警告', async function() {
            let logs = []
            let n = 0
            let f = await serve({}, (wsc) => wsc.terminate())
            open({ url: f.url, debug: true, close: () => n++, funLog: (...args) => logs.push(args) })
            await waitUntil(() => n === 1, 'closed')
            assert.deepEqual(logs, [])
        })

        it('對照: 名單已取得後之重連失敗只通知opt.error, 不警告', async function() {
            let logs = []
            let pass = true
            let n = 0
            let f = await startFixture((wsc) => {
                wsc.on('message', (m) => reply(wsc, JSON.parse(String(m)), { output: { sys: 'sys', funcs: ['f'] } }))
            }, { verifyClient: () => pass })
            let pm = open({ url: f.url, debug: true, close: () => n++, funLog: (...args) => logs.push(args) })
            let wo = await pm
            pass = false
            f.terminateAll()
            await waitUntil(() => n === 3, 'reconnection failed twice') //第1次為中斷, 其後兩次為握手被拒
            assert.deepEqual([logs, Object.keys(wo)], [[], ['f']])
        })

        it('於連線失敗之警告內(opt.funLog)關閉者: Promise維持不落定, 不再重連, 其後沒有任何回呼', async function() {
            let ps = []
            let evs = []
            let pm = open({ url: 'ws://127.0.0.1:1', debug: true, close: () => evs.push('close'), reconn: () => evs.push('reconn'), funLog: () => ps.push(pm.close()) })
            await waitUntil(() => ps.length === 1, 'closed in the warning')
            await ps[0]
            assert.deepEqual([await stillPending(pm, 1200), evs], [true, []])
        })

        it('收到失敗之同時關閉者不警告', async function() {
            let logs = []
            let n = 0
            let f = await serve({}, (wsc, msg) => reply(wsc, msg, { output: { err: MARK }, reject: true }))
            let pm = open({ url: f.url, debug: true, funLog: (...args) => logs.push(args) })

            //於使用者端處理該則回覆之後、其後續步驟之前關閉; emit為繼承而來, 用畢即移除
            let emit = WebSocket.prototype.emit
            WebSocket.prototype.emit = function(name, ...args) {
                let r = emit.call(this, name, ...args)
                if (name === 'message' && String(args[0]).includes(MARK)) {
                    n++
                    pm.close()
                }
                return r
            }
            try {
                await waitUntil(() => n === 1, 'reply received')
            }
            finally {
                delete WebSocket.prototype.emit
            }
            assert.equal(await stillPending(pm, 100), true)
            assert.deepEqual(logs, [])
        })

    })


    describe('〈C8〉連線之中斷與失敗一律重連, 沒有永久終止者, 建構之Promise不落定', function() {

        //列: [案名, 起始(回傳網址)]
        let rows = [
            ['沒有伺服器', async () => 'ws://127.0.0.1:1'],
            ['握手被拒', async () => (await startFixture(() => {}, { verifyClient: () => false })).url],
            ['伺服器端以1000正常關閉', async () => (await serve({}, (wsc) => wsc.close(1000))).url],
            ['伺服器端以1008關閉', async () => (await serve({}, (wsc) => wsc.close(1008, 'policy'))).url],
            ['伺服器端強制中斷', async () => (await serve({}, (wsc) => wsc.terminate())).url],
        ]
        for (let [name, start] of rows) {
            it(`${name}`, async function() {
                let n = 0
                let pm = open({ url: await start(), reconn: () => n++ })
                await waitUntil(() => n >= 2, 'reconnected twice')
                assert.equal(await stillPending(pm, 50), true)
            })
        }

    })

})
