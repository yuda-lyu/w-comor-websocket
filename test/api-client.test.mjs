//api層: 本套件使用者端(於本程序內建立, 只連127.0.0.1之夾具伺服器或子行程伺服器)之連線設定、呼叫落定、重連與函數綁定
//案名前綴對應規則帳本(sgud/rule/rulebook.md): 〈C1〉連線設定 〈C2〉呼叫必落定 〈C3〉重連 〈C4〉函數綁定 〈C5〉回呼 〈C6〉與本套件伺服器之端對端
//使用者端尚無close(): 每個測試結束時由trackReconn清除其1秒重連計時器並暫停排程, 夾具伺服器隨之關閉, 使行程能自然結束
import assert from 'assert'
import fs from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import {
    srcFile, loadClient, startFixture, funcsReply, startChild, killAll, freePort, WebSocket,
    wait, waitUntil, watchUnhandled, spyEvem, spyHttpRequest, spyPendings, trackReconn, settle, stillPending
} from './tools/comorWsTools.mjs'


let Client = null
let guard = null
let fixtures = []
let uw = null
let leaks = []


//reply, 夾具伺服器對一則請求之回覆
function reply(wsc, msg, extra) {
    wsc.send(JSON.stringify(Object.assign({ token: msg.token, _id: msg._id, func: msg.func }, extra)))
}


//serve, 起夾具伺服器: table[func](wsc, msg, f)自訂回覆(未列者不回覆), names為getFuncs回覆之函數名稱(或函數(wsc, msg)自訂回覆); f.msgs為收到之全部請求, f.hold為true時握手暫不放行
async function serve(table = {}, names = null) {
    let msgs = []
    let pend = []
    let allow = true //握手放行之判定值(夾具一律放行)
    let f = null
    f = await startFixture(function(wsc) {
        wsc.on('message', function(m) {
            let msg = null
            try {
                msg = JSON.parse(Buffer.from(m).toString('utf8'))
            }
            catch (err) {
                return
            }
            msgs.push(msg)
            if (msg.func === 'getFuncs') {
                if (typeof names === 'function') {
                    names(wsc, msg, f)
                }
                else {
                    wsc.send(funcsReply(msg, names === null ? Object.keys(table) : names))
                }
                return
            }
            let h = table[msg.func]
            if (h) {
                h(wsc, msg, f)
            }
        })
    }, {
        verifyClient: function(info, cb) {
            if (f.hold) {
                pend.push(cb)
            }
            else {
                cb(allow)
            }
        },
    })
    f.msgs = msgs
    f.hold = false
    f.release = function() {
        f.hold = false
        for (let cb of pend.splice(0)) {
            cb(allow)
        }
    }
    //close, 關閉前先放行被扣住之握手(否則其連線不在clients內, 伺服器無法關閉)
    let origClose = f.close
    f.close = function() {
        f.release()
        return origClose()
    }
    f.callsOf = function(func) {
        return msgs.filter(function(m) {
            return m.func === func
        })
    }
    fixtures.push(f)
    return f
}


//connect, 建立使用者端並等其取得函數(逾時拋錯), rec為各回呼之紀錄
async function connect(url, extra = {}) {
    let rec = { open: [], close: [], error: [], reconn: [] }
    let opt = Object.assign({
        url,
        open: function() {
            rec.open.push(Date.now())
        },
        close: function() {
            rec.close.push(Date.now())
        },
        error: function(err) {
            rec.error.push(err)
        },
        reconn: function() {
            rec.reconn.push(Date.now())
        },
    }, extra)
    let pm = new Client(opt)
    let st = await settle(pm, 6000)
    assert.strictEqual(st.state, 'resolved')
    return { wo: st.value, rec, opt, pm }
}


describe('api-client', function() {
    this.timeout(60000)

    before(async function() {
        Client = await loadClient()
        guard = trackReconn()
    })

    after(async function() {
        guard.restore()
        await killAll()
        assert.deepStrictEqual(leaks, [], 'unhandled rejections found in these cases')
    })

    beforeEach(function() {
        guard.begin()
        uw = watchUnhandled()
    })

    afterEach(async function() {
        await guard.endTest()
        for (let f of fixtures.splice(0)) {
            await f.close()
        }
        await killAll()
        let n = await uw.stop()
        if (n > 0) {
            leaks.push(this.currentTest.title)
        }
    })


    describe('〈C1〉連線設定: url與token給了即用於握手與每則訊息, 不寫回opt', function() {

        //握手網址之token由下層w-websocket-client以encodeURIComponent編碼(本套件傳原值, 不自行編碼, 否則雙重編碼), 期望值於測試內以encodeURIComponent獨立算出
        let tokens = ['abc', 'a=b', 'a&b', '100%', '%41', 'a+b', 'a b', '中文token', '日本語=&%+ 😀', '?x#y', '=', '&', '%', '+', 'x=1&token=2', ' lead', 'trail ', '*', '/', '?', '#', '😀', ' ', 'a/b?c#d']
        tokens.forEach(function(t) {
            it(`token "${t}": 握手網址帶encodeURIComponent後之值(只編碼一次, 解碼得原值), 每則訊息帶原值`, async function() {
                let f = await serve({
                    echo: function(wsc, msg) {
                        reply(wsc, msg, { output: msg.input })
                    },
                })
                let { wo } = await connect(f.url, { token: t })
                let r = await wo.echo({ a: 1 })
                assert.deepStrictEqual(r, { a: 1 })
                assert.strictEqual(f.requests.length, 1)
                assert.strictEqual(f.requests[0], `/?token=${encodeURIComponent(t)}`)
                assert.strictEqual(new URL(f.requests[0], 'http://x').searchParams.get('token'), t)
                assert.ok(f.msgs.length >= 2)
                for (let m of f.msgs) {
                    assert.strictEqual(m.token, t, 'every message carries the raw token')
                }
            })
        })

        //url含路徑: 同一張token表, 路徑保留(不被強加尾斜線), token附於查詢
        tokens.forEach(function(t) {
            it(`url含路徑, token "${t}": 握手網址為/api?token=編碼值(只編碼一次), 每則訊息帶原值`, async function() {
                let f = await serve({
                    echo: function(wsc, msg) {
                        reply(wsc, msg, { output: msg.input })
                    },
                })
                let { wo } = await connect(`${f.url}/api`, { token: t })
                assert.deepStrictEqual(await wo.echo({ a: 1 }), { a: 1 })
                assert.strictEqual(f.requests.length, 1)
                assert.strictEqual(f.requests[0], `/api?token=${encodeURIComponent(t)}`)
                assert.strictEqual(new URL(f.requests[0], 'http://x').searchParams.get('token'), t)
                for (let m of f.msgs) {
                    assert.strictEqual(m.token, t)
                }
            })
        })

        //url含路徑與既有查詢: 路徑與其他查詢保留, 既有之token參數被取代(握手只帶一個token), 期望值逐案以字面寫出
        let tkSp = 'a b+c'
        let tkEnc = 'a%20b%2Bc'
        let urlForms = [
            ['/api', `/api?token=${tkEnc}`],
            ['/api/', `/api/?token=${tkEnc}`],
            ['/a/b?x=1', `/a/b?x=1&token=${tkEnc}`],
            ['?x=1', `/?x=1&token=${tkEnc}`],
            ['?token=old', `/?token=${tkEnc}`],
            ['/api?x=1&token=old&y=2', `/api?x=1&y=2&token=${tkEnc}`],
            ['/api?token=old&token=old2&z=%20', `/api?z=%20&token=${tkEnc}`],
        ]
        urlForms.forEach(function([suffix, expected]) {
            it(`url含路徑與既有查詢 ${suffix}: 握手網址為${expected}, 伺服端取得之token為原值, 每則訊息帶原值`, async function() {
                let f = await serve({
                    echo: function(wsc, msg) {
                        reply(wsc, msg, { output: msg.input })
                    },
                })
                let { wo } = await connect(`${f.url}${suffix}`, { token: tkSp })
                assert.deepStrictEqual(await wo.echo({ a: 1 }), { a: 1 })
                assert.strictEqual(f.requests.length, 1)
                assert.strictEqual(f.requests[0], expected)
                assert.deepStrictEqual(new URL(f.requests[0], 'http://x').searchParams.getAll('token'), [tkSp])
                for (let m of f.msgs) {
                    assert.strictEqual(m.token, tkSp)
                }
            })
        })

        it('未給token而url含路徑: 握手網址之token為預設*, 每則訊息帶*', async function() {
            let f = await serve({
                echo: function(wsc, msg) {
                    reply(wsc, msg, { output: 'ok' })
                },
            })
            let { wo } = await connect(`${f.url}/api?x=1`)
            assert.strictEqual(await wo.echo(null), 'ok')
            assert.strictEqual(f.requests[0], '/api?x=1&token=*')
            for (let m of f.msgs) {
                assert.strictEqual(m.token, '*')
            }
        })

        //token未給(undefined、null): 維持預設*, 握手與每則訊息皆帶(裁示: 未給取預設, 與現況同)
        let unsetTokens = [['未給', undefined], ['null', null]]
        unsetTokens.forEach(function([name, v]) {
            it(`token為${name}: 視為未給, 握手與每則訊息皆用預設*`, async function() {
                let f = await serve({
                    echo: function(wsc, msg) {
                        reply(wsc, msg, { output: 'ok' })
                    },
                })
                let { wo } = await connect(f.url, { token: v })
                assert.strictEqual(await wo.echo(null), 'ok')
                assert.strictEqual(f.requests[0], '/?token=*')
                for (let m of f.msgs) {
                    assert.strictEqual(m.token, '*')
                }
            })
        })

        //給了而不是可編碼之非空字串(非字串、空字串、含孤立代理碼元者無法經encodeURIComponent編碼): 建構所回傳之Promise以rd.strict所拋之錯誤reject, 訊息為固定詞彙不含傳入之值, 不建立任何連線亦不起重連計時器
        let lone = String.fromCharCode(0xD800)
        let secret = 'SECRET-VALUE-7741'
        let badTokens = [['空字串', ''], ['數字', 123], ['0', 0], ['false', false], ['NaN', NaN], ['true', true], ['物件', {}], ['陣列', ['x']], ['函數', function() {}], ['Symbol', Symbol('s')], ['孤立之高代理碼元', lone], ['含孤立低代理碼元之文字', 'ab' + String.fromCharCode(0xDC00) + 'cd'], ['含孤立代理碼元之機密字串', secret + lone]]
        let tcpCount = function() {
            return process.getActiveResourcesInfo().filter(function(s) {
                return s === 'TCPSocketWrap' || s === 'TCPConnectWrap'
            }).length
        }
        badTokens.forEach(function([name, v]) {
            it(`token為${name}: 建構所回傳之Promise以固定訊息reject, 不建立連線(下層未被呼叫)、不起重連計時器、不呼叫任何回呼`, async function() {
                let f = await serve({})
                let spy = spyHttpRequest(f.port, f.port) //記錄連往夾具埠之連線嘗試(ws建構時即同步呼叫http.request)
                try {
                    let rec = { open: 0, close: 0, error: 0, reconn: 0 }
                    let tcp0 = tcpCount()
                    let pm = new Client({
                        url: f.url,
                        token: v,
                        open: function() {
                            rec.open++
                        },
                        close: function() {
                            rec.close++
                        },
                        error: function() {
                            rec.error++
                        },
                        reconn: function() {
                            rec.reconn++
                        },
                    })
                    assert.ok(pm instanceof Promise, 'a Promise is returned, not thrown')
                    assert.strictEqual(spy.calls.length, 0, 'no connection attempt at construction')
                    assert.strictEqual(guard.pending(), 0, 'no reconnect timer at construction')
                    let st = await settle(pm, 2000)
                    assert.strictEqual(st.state, 'rejected')
                    assert.ok(st.error instanceof Error)
                    assert.strictEqual(st.error.message, 'invalid opt.token: must be a non-empty well-formed string')
                    assert.strictEqual(st.error.code, undefined, 'no code is added')
                    assert.strictEqual(st.error.message.includes(secret), false)

                    //否定觀察窗: 其後仍無連線嘗試、無重連計時器、無回呼
                    await wait(150)
                    assert.strictEqual(spy.calls.length, 0)
                    assert.strictEqual(f.requests.length, 0)
                    assert.strictEqual(guard.pending(), 0)
                    assert.ok(tcpCount() <= tcp0, 'no tcp connection is created')
                    assert.deepStrictEqual(rec, { open: 0, close: 0, error: 0, reconn: 0 })
                }
                finally {
                    spy.restore()
                }
            })
        })

        it('token之取值拋錯: 同為給了而無效, 以固定訊息reject(不含存取器拋出之訊息), 不建立連線', async function() {
            let f = await serve({})
            let spy = spyHttpRequest(f.port, f.port)
            try {
                let opt = { url: f.url }
                Object.defineProperty(opt, 'token', {
                    enumerable: true,
                    get() {
                        throw new Error(secret)
                    },
                })
                let st = await settle(new Client(opt), 2000)
                assert.strictEqual(st.state, 'rejected')
                assert.strictEqual(st.error.message, 'invalid opt.token: must be a non-empty well-formed string')
                await wait(100)
                assert.strictEqual(spy.calls.length, 0)
                assert.strictEqual(guard.pending(), 0)
            }
            finally {
                spy.restore()
            }
        })

        //opt本身非一般物件(讀不到token, 無從判斷是否給了): 同樣以rd.strict所拋之錯誤reject, 不連預設之ws://localhost:8080
        let revoked = Proxy.revocable({}, {})
        revoked.revoke()
        let badOpts = [['陣列', []], ['數字', 5], ['字串', 'ws://x'], ['函數', function() {}], ['類別實例', new (class Foo {})()], ['已撤銷之Proxy(讀取即拋錯)', revoked.proxy]]
        badOpts.forEach(function([name, v]) {
            it(`opt為${name}: 建構所回傳之Promise以固定訊息reject, 不建立連線與重連計時器`, async function() {
                let f = await serve({})
                let spy = spyHttpRequest(f.port) //預設埠8080
                try {
                    let st = await settle(new Client(v), 2000)
                    assert.strictEqual(st.state, 'rejected')
                    assert.strictEqual(st.error.message, 'invalid opt: must be a readable object')
                    await wait(100)
                    assert.strictEqual(spy.calls.length, 0)
                    assert.strictEqual(f.requests.length, 0)
                    assert.strictEqual(guard.pending(), 0)
                }
                finally {
                    spy.restore()
                }
            })
        })

        let badUrls = [['未給', undefined], ['null', null], ['空字串', ''], ['數字', 5], ['true', true], ['物件', {}], ['陣列', ['ws://x']], ['函數', function() {}]]
        badUrls.forEach(function([name, v]) {
            it(`url為${name}: 視為未給, 連往預設ws://localhost:8080(以攔截器改連夾具)`, async function() {
                let f = await serve({})
                let spy = spyHttpRequest(f.port)
                try {
                    let { wo } = await connect(v, { token: 'u', url: v })
                    assert.deepStrictEqual(Object.keys(wo), [])
                    assert.strictEqual(spy.calls.length >= 1, true, 'connected to the default port 8080')
                    assert.strictEqual(spy.calls[0].port, 8080)
                    assert.strictEqual(spy.calls[0].host, 'localhost')
                    assert.strictEqual(spy.calls[0].path, '/?token=u')
                }
                finally {
                    spy.restore()
                }
            })
        })

        it('opt未給或為null: 以預設url與token連線, 不拋錯', async function() {
            for (let v of [undefined, null]) {
                let f = await serve({})
                let spy = spyHttpRequest(f.port)
                try {
                    let st = await settle(new Client(v), 6000)
                    assert.strictEqual(st.state, 'resolved')
                    assert.strictEqual(spy.calls[0].port, 8080)
                    assert.strictEqual(f.requests[0], '/?token=*')
                    assert.strictEqual(f.msgs[0].token, '*')
                }
                finally {
                    spy.restore()
                }
            }
        })

        it('不寫回opt: 呼叫端之opt於建立與呼叫後鍵與值皆不變(未給url與token者亦不被補上預設)', async function() {
            let f = await serve({
                echo: function(wsc, msg) {
                    reply(wsc, msg, { output: 1 })
                },
            })
            let spy = spyHttpRequest(f.port)
            try {
                let rec = []
                let fnOpen = function() {
                    rec.push('open')
                }
                let opt = {
                    open: fnOpen,
                }
                let st = await settle(new Client(opt), 6000)
                assert.strictEqual(st.state, 'resolved')
                assert.strictEqual(await st.value.echo(null), 1)
                assert.deepStrictEqual(Object.keys(opt), ['open'])
                assert.strictEqual(opt.open, fnOpen)
                assert.strictEqual('url' in opt, false)
                assert.strictEqual('token' in opt, false)
                assert.deepStrictEqual(rec, ['open'])
            }
            finally {
                spy.restore()
            }
        })

        it('給了url與token之opt: 建立與呼叫後鍵與值皆不變', async function() {
            let f = await serve({
                echo: function(wsc, msg) {
                    reply(wsc, msg, { output: 1 })
                },
            })
            let opt = { url: f.url, token: 'tk', open: function() {} }
            let before = Object.assign({}, opt)
            let st = await settle(new Client(opt), 6000)
            assert.strictEqual(st.state, 'resolved')
            assert.strictEqual(await st.value.echo(null), 1)
            assert.deepStrictEqual(Object.keys(opt), Object.keys(before))
            for (let k of Object.keys(before)) {
                assert.strictEqual(opt[k], before[k])
            }
        })

        it('已凍結之opt: 不因寫回而拋錯, 照常運作', async function() {
            let f = await serve({
                echo: function(wsc, msg) {
                    reply(wsc, msg, { output: 'ok' })
                },
            })
            let opt = Object.freeze({ url: f.url, token: 'u' })
            let st = await settle(new Client(opt), 6000)
            assert.strictEqual(st.state, 'resolved')
            assert.strictEqual(await st.value.echo(null), 'ok')
        })

        it('opt只讀取一次: 建立後改動opt.url與opt.token不影響其後之訊息與重連; 各鍵之讀取次數不隨呼叫與重連增加', async function() {
            let f = await serve({
                echo: function(wsc, msg) {
                    reply(wsc, msg, { output: msg.token })
                },
            })
            let reads = { url: 0, token: 0 }
            let st = { url: f.url, token: 'first' }
            let opt = {}
            Object.defineProperty(opt, 'url', {
                enumerable: true,
                configurable: true,
                get() {
                    reads.url++
                    return st.url
                },
            })
            Object.defineProperty(opt, 'token', {
                enumerable: true,
                configurable: true,
                get() {
                    reads.token++
                    return st.token
                },
            })
            let r1 = await settle(new Client(opt), 6000)
            assert.strictEqual(r1.state, 'resolved')
            let wo2 = r1.value
            st.url = 'ws://127.0.0.1:1'
            st.token = 'changed'
            assert.strictEqual(await wo2.echo(null), 'first', 'the message token is the one read at creation')
            f.terminateAll()
            await waitUntil(function() {
                return f.requests.length >= 2
            }, 'reconnected with the original url', 8000)
            assert.strictEqual(f.requests[f.requests.length - 1], '/?token=first')
            assert.deepStrictEqual(reads, { url: 1, token: 1 })
        })

        it('opt.debug為true時: 無效之url與四個回呼各以固定詞彙警告並帶預設值說明(不含傳入之值); token給了而無效不屬警告而是reject, 不經funLog', async function() {

            //同一tag與key每個行程只警告一次, 故本案須為本檔唯一以debug為true建立使用端者
            let f = await serve({})
            let spy = spyHttpRequest(f.port)
            let msgs = []
            try {

                //token無效(strict)者reject, 其前不輸出任何警告(token先於其他鍵讀取, 不消耗其他鍵之警告額度)
                let bad = await settle(new Client({
                    url: 5,
                    token: String.fromCharCode(0xD800),
                    debug: true,
                    funLog: function(m) {
                        msgs.push(m)
                    },
                }), 2000)
                assert.strictEqual(bad.state, 'rejected')
                assert.strictEqual(bad.error.message, 'invalid opt.token: must be a non-empty well-formed string')
                assert.deepStrictEqual(msgs, [])

                let st = await settle(new Client({
                    url: 5,
                    open: secret,
                    close: secret,
                    error: secret,
                    reconn: secret,
                    debug: true,
                    funLog: function(m) {
                        msgs.push(m)
                    },
                }), 6000)
                assert.strictEqual(st.state, 'resolved')
            }
            finally {
                spy.restore()
            }
            let tag = '[w-comor-websocket WComorWebsocketClient]'
            assert.deepStrictEqual(msgs, [
                `${tag} invalid opt.url: must be a non-empty string, using default ws://localhost:8080`,
                `${tag} invalid opt.open: must be a function, using default none`,
                `${tag} invalid opt.close: must be a function, using default none`,
                `${tag} invalid opt.error: must be a function, using default none`,
                `${tag} invalid opt.reconn: must be a function, using default none`,
            ])
            assert.strictEqual(msgs.join('\n').includes(secret), false)
        })
    })


    describe('〈C2〉每次呼叫必落定', function() {

        //回覆之原樣落定(判準為回覆帶該次呼叫之_id, 不是output之真假)
        let outs = [
            ['0', 0],
            ['false', false],
            ['空字串', ''],
            ['null', null],
            ['物件', { a: [1, 2], b: { c: 'd' } }],
            ['字串', 'text'],
            ['負數', -5],
            ['陣列', [0, false, '']],
        ]
        outs.forEach(function([name, v]) {
            it(`伺服器回覆output為${name}: 原樣resolve`, async function() {
                let f = await serve({
                    f: function(wsc, msg) {
                        reply(wsc, msg, { output: v })
                    },
                })
                let { wo } = await connect(f.url)
                let st = await settle(wo.f(null))
                assert.strictEqual(st.state, 'resolved')
                assert.deepStrictEqual(st.value, v)
            })
        })

        it('伺服器回覆不含output(函數回傳undefined): resolve為undefined', async function() {
            let f = await serve({
                f: function(wsc, msg) {
                    reply(wsc, msg, {})
                },
            })
            let { wo } = await connect(f.url)
            let st = await settle(wo.f(null))
            assert.strictEqual(st.state, 'resolved')
            assert.strictEqual(st.value, undefined)
        })

        it('伺服器端函數拒絕(reject為true): 以Error拒絕, code為W_COMOR_REMOTE_ERROR, 訊息為err, 帶remoteName與remoteCode', async function() {
            let f = await serve({
                f: function(wsc, msg) {
                    reply(wsc, msg, { output: { err: 'bad thing', name: 'MyErr', code: 'E1' }, reject: true })
                },
            })
            let { wo } = await connect(f.url)
            let st = await settle(wo.f(null))
            assert.strictEqual(st.state, 'rejected')
            assert.ok(st.error instanceof Error)
            assert.strictEqual(st.error.code, 'W_COMOR_REMOTE_ERROR')
            assert.strictEqual(st.error.message, 'bad thing')
            assert.strictEqual(st.error.remoteName, 'MyErr')
            assert.strictEqual(st.error.remoteCode, 'E1')
        })

        let rejShapes = [
            ['無name與code', { err: 'only message' }, 'only message', false, false],
            ['err為數字', { err: 5 }, '5', false, false],
            ['output為null', null, '', false, false],
            ['output無err', {}, '', false, false],
            ['code為數字0(有值)', { err: 'x', code: 0 }, 'x', false, true],
            ['err為轉字串會拋錯之物件(自帶非函數之toString)', { err: { toString: 1 }, name: 'N' }, '', true, false],
        ]
        rejShapes.forEach(function([name, out, msg, hasName, hasCode]) {
            it(`reject為true且${name}: 仍以REMOTE_ERROR拒絕, 屬性依有無帶出`, async function() {
                let f = await serve({
                    f: function(wsc, m) {
                        reply(wsc, m, { output: out, reject: true })
                    },
                })
                let { wo } = await connect(f.url)
                let st = await settle(wo.f(null))
                assert.strictEqual(st.state, 'rejected')
                assert.strictEqual(st.error.code, 'W_COMOR_REMOTE_ERROR')
                assert.strictEqual(st.error.message, msg)
                assert.strictEqual('remoteName' in st.error, hasName)
                assert.strictEqual('remoteCode' in st.error, hasCode)
            })
        })

        let notTrue = [['字串true', 'true'], ['數字1', 1], ['false', false], ['null', null], ['陣列', []], ['物件', {}]]
        notTrue.forEach(function([name, v]) {
            it(`reject旗標為${name}(非布林true): 不視為拒絕, 依output resolve`, async function() {
                let f = await serve({
                    f: function(wsc, msg) {
                        reply(wsc, msg, { output: 'fine', reject: v })
                    },
                })
                let { wo } = await connect(f.url)
                let st = await settle(wo.f(null))
                assert.strictEqual(st.state, 'resolved')
                assert.strictEqual(st.value, 'fine')
            })
        })

        function circ() {
            let a = {}
            a.a = a
            return a
        }
        let bads = [
            ['BigInt', function() {
                return { n: 10n }
            }],
            ['循環參照', circ],
            ['toJSON拋錯', function() {
                return {
                    toJSON() {
                        throw new Error('toJSON failed')
                    },
                }
            }, 'can not send: bad, toJSON failed'],
            ['toJSON拋出其message存取器會拋錯之值', function() {
                return {
                    toJSON() {
                        // eslint-disable-next-line no-throw-literal
                        throw {
                            get message() {
                                throw new Error('message getter failed')
                            },
                        }
                    },
                }
            }, 'can not send: bad, '],
            ['toJSON拋出不帶message之值', function() {
                return {
                    toJSON() {
                        // eslint-disable-next-line no-throw-literal
                        throw {}
                    },
                }
            }, 'can not send: bad, '],
        ]
        bads.forEach(function([name, mkInput, expMsg]) {
            it(`輸入含${name}: 立即以W_COMOR_INVALID_INPUT拒絕, 不送出, 不殘留監聽與待回覆登記, 其後呼叫照常`, async function() {
                let sp = spyEvem()
                let pend = spyPendings()
                try {
                    let f = await serve({
                        bad: function(wsc, msg) {
                            reply(wsc, msg, { output: 'should not happen' })
                        },
                        good: function(wsc, msg) {
                            reply(wsc, msg, { output: 'good' })
                        },
                    })
                    let { wo } = await connect(f.url)
                    let st = await settle(wo.bad(mkInput()))
                    assert.strictEqual(st.state, 'rejected')
                    assert.strictEqual(st.error.code, 'W_COMOR_INVALID_INPUT')
                    assert.ok(st.error instanceof Error)

                    //訊息為'can not send: <函數名稱>, <原生錯誤訊息>', 原生訊息無法取得時為空字串(不為undefined)
                    assert.ok(st.error.message.startsWith('can not send: bad, '), st.error.message)
                    if (expMsg !== undefined) {
                        assert.strictEqual(st.error.message, expMsg)
                    }
                    assert.strictEqual(await wo.good(null), 'good')
                    assert.strictEqual(f.callsOf('bad').length, 0, 'nothing is sent')
                    assert.deepStrictEqual(sp.leftover(), [])
                    for (let m of f.msgs) {
                        assert.strictEqual(pend.has(m._id), false)
                    }
                }
                finally {
                    sp.restore()
                    pend.restore()
                }
            })
        })

        it('輸入為undefined: 視為null送出', async function() {
            let f = await serve({
                f: function(wsc, msg) {
                    reply(wsc, msg, { output: msg.input === null ? 'null-input' : 'other' })
                },
            })
            let { wo } = await connect(f.url)
            assert.strictEqual(await wo.f(undefined), 'null-input')
            assert.strictEqual(await wo.f(), 'null-input')
        })

        it('送出時ws.send同步拋錯: 以INVALID_INPUT拒絕, 不殘留監聽與待回覆登記, 其後呼叫照常', async function() {
            let sp = spyEvem()
            let pend = spyPendings()
            let origSend = WebSocket.prototype.send
            let sentIds = []
            WebSocket.prototype.send = function(data, ...rest) {
                let msg = JSON.parse(data)
                if (msg.func === 'throws') {
                    sentIds.push(msg._id)
                    throw new Error('send exploded')
                }
                if (msg.func === 'throwsBare') {
                    sentIds.push(msg._id)
                    // eslint-disable-next-line no-throw-literal
                    throw {}
                }
                return origSend.call(this, data, ...rest)
            }
            try {
                let f = await serve({
                    good: function(wsc, msg) {
                        reply(wsc, msg, { output: 'good' })
                    },
                    throws: function() {},
                    throwsBare: function() {},
                })
                let { wo } = await connect(f.url)
                let st = await settle(wo.throws(null))
                assert.strictEqual(st.state, 'rejected')
                assert.strictEqual(st.error.code, 'W_COMOR_INVALID_INPUT')

                //訊息為'can not send: <函數名稱>, <原生錯誤訊息>', 拋出之值不帶message時為空字串(不為undefined)
                assert.strictEqual(st.error.message, 'can not send: throws, send exploded')
                let st2 = await settle(wo.throwsBare(null))
                assert.strictEqual(st2.state, 'rejected')
                assert.strictEqual(st2.error.code, 'W_COMOR_INVALID_INPUT')
                assert.strictEqual(st2.error.message, 'can not send: throwsBare, ')
                assert.strictEqual(await wo.good(null), 'good')
                assert.strictEqual(sentIds.length, 2)
                assert.strictEqual(pend.has(sentIds[0]), false)
                assert.strictEqual(pend.has(sentIds[1]), false)
                assert.deepStrictEqual(sp.leftover(), [])
            }
            finally {
                WebSocket.prototype.send = origSend
                sp.restore()
                pend.restore()
            }
        })

        it('送出之回呼回報錯誤: 以DISCONNECTED拒絕, 通知opt.error, 不殘留監聽與待回覆登記', async function() {
            let sp = spyEvem()
            let pend = spyPendings()
            let origSend = WebSocket.prototype.send
            let sentIds = []
            WebSocket.prototype.send = function(data, cb, ...rest) {
                let msg = JSON.parse(data)
                if (msg.func === 'cbfail') {
                    sentIds.push(msg._id)
                    setImmediate(function() {
                        cb(new Error('write failed'))
                    })
                    return undefined
                }
                return origSend.call(this, data, cb, ...rest)
            }
            try {
                let f = await serve({
                    good: function(wsc, msg) {
                        reply(wsc, msg, { output: 'good' })
                    },
                    cbfail: function() {},
                })
                let { wo, rec } = await connect(f.url)
                let st = await settle(wo.cbfail(null))
                assert.strictEqual(st.state, 'rejected')
                assert.strictEqual(st.error.code, 'W_COMOR_DISCONNECTED')
                assert.strictEqual(st.error.message, 'connection is closed before getting the reply')
                assert.strictEqual(rec.error.length, 1)
                assert.strictEqual(rec.error[0].message, 'write failed')
                assert.strictEqual(await wo.good(null), 'good')
                assert.strictEqual(pend.has(sentIds[0]), false)
                assert.deepStrictEqual(sp.leftover(), [])
            }
            finally {
                WebSocket.prototype.send = origSend
                sp.restore()
                pend.restore()
            }
        })

        it('連線中斷時進行中之呼叫: 全數以DISCONNECTED拒絕, 已回覆者不受影響, 不殘留', async function() {
            let sp = spyEvem()
            let pend = spyPendings()
            try {
                let f = await serve({
                    hang: function() {},
                    ok: function(wsc, msg) {
                        reply(wsc, msg, { output: 'done' })
                    },
                })
                let { wo, rec } = await connect(f.url)
                assert.strictEqual(await wo.ok(null), 'done')
                let ps = [wo.hang({ i: 1 }), wo.hang({ i: 2 }), wo.hang({ i: 3 })]
                await waitUntil(function() {
                    return f.callsOf('hang').length === 3
                }, 'server received 3 calls')
                f.terminateAll()
                let sts = await Promise.all(ps.map(function(p) {
                    return settle(p, 5000)
                }))
                for (let st of sts) {
                    assert.strictEqual(st.state, 'rejected')
                    assert.strictEqual(st.error.code, 'W_COMOR_DISCONNECTED')
                    assert.strictEqual(st.error.message, 'connection is closed before getting the reply')
                }
                await waitUntil(function() {
                    return rec.close.length >= 1
                }, 'close callback')
                assert.deepStrictEqual(sp.leftover(), [])
                for (let m of f.msgs) {
                    assert.strictEqual(pend.has(m._id), false)
                }
            }
            finally {
                sp.restore()
                pend.restore()
            }
        })

        it('連線中斷後(重連前)呼叫: 立即以DISCONNECTED拒絕, 訊息含函數名稱, 不排隊亦不於重連後重送', async function() {
            let f = await serve({
                hang: function() {},
                ok: function(wsc, msg) {
                    reply(wsc, msg, { output: 'done' })
                },
            })
            let { wo, rec } = await connect(f.url)
            f.terminateAll()
            await waitUntil(function() {
                return rec.close.length >= 1
            }, 'close callback')
            let st = await settle(wo.hang({ x: 1 }), 1000)
            assert.strictEqual(st.state, 'rejected')
            assert.strictEqual(st.error.code, 'W_COMOR_DISCONNECTED')
            assert.strictEqual(st.error.message, 'client is disconnected, can not call: hang')
            await waitUntil(function() {
                return rec.open.length >= 2
            }, 'reconnected', 8000)
            await waitUntil(function() {
                return f.callsOf('getFuncs').length >= 2
            }, 'getFuncs sent again', 8000)
            assert.strictEqual(await wo.ok(null), 'done')
            assert.strictEqual(f.callsOf('hang').length, 0, 'the call made while disconnected is never sent')
        })

        it('重連之連線建立期間(尚未open)呼叫: 立即以DISCONNECTED拒絕, 不排隊', async function() {
            let f = await serve({
                hang: function() {},
                ok: function(wsc, msg) {
                    reply(wsc, msg, { output: 'done' })
                },
            })
            let { wo, rec } = await connect(f.url)
            f.hold = true
            f.terminateAll()
            await waitUntil(function() {
                return rec.reconn.length >= 1
            }, 'reconn callback (the new connection is being established)', 8000)
            let st = await settle(wo.hang(null), 1000)
            assert.strictEqual(st.state, 'rejected')
            assert.strictEqual(st.error.code, 'W_COMOR_DISCONNECTED')
            f.release()
            await waitUntil(function() {
                return rec.open.length >= 2
            }, 'reconnected', 8000)
            assert.strictEqual(await wo.ok(null), 'done')
            assert.strictEqual(f.callsOf('hang').length, 0)
        })

        it('多次呼叫(成功與遠端拒絕交錯)落定後: 不殘留以_id為名之監聽, 待回覆表不含任一_id', async function() {
            let sp = spyEvem()
            let pend = spyPendings()
            try {
                let f = await serve({
                    yes: function(wsc, msg) {
                        reply(wsc, msg, { output: msg.input })
                    },
                    no: function(wsc, msg) {
                        reply(wsc, msg, { output: { err: 'nope' }, reject: true })
                    },
                })
                let { wo } = await connect(f.url)
                for (let i = 0; i < 12; i++) {
                    if (i % 2 === 0) {
                        assert.strictEqual(await wo.yes(i), i)
                    }
                    else {
                        let st = await settle(wo.no(i))
                        assert.strictEqual(st.state, 'rejected')
                    }
                }
                assert.deepStrictEqual(sp.leftover(), [])
                assert.strictEqual(f.msgs.length, 13)
                for (let m of f.msgs) {
                    assert.strictEqual(pend.has(m._id), false)
                }
            }
            finally {
                sp.restore()
                pend.restore()
            }
        })

        it('並行多筆呼叫之回覆亂序: 各自對應到自己之呼叫', async function() {
            let f = await serve({
                slow: function(wsc, msg) {
                    setTimeout(function() {
                        reply(wsc, msg, { output: msg.input.v })
                    }, msg.input.ms)
                },
            })
            let { wo } = await connect(f.url)
            let ps = []
            for (let i = 0; i < 10; i++) {
                ps.push(wo.slow({ ms: (10 - i) * 25, v: `v${i}` }))
            }
            let rs = await Promise.all(ps)
            assert.deepStrictEqual(rs, ['v0', 'v1', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8', 'v9'])
        })

        it('重複之回覆與無對應之回覆: 忽略, 不影響已落定之結果與後續呼叫', async function() {
            let f = await serve({
                f: function(wsc, msg) {
                    reply(wsc, msg, { output: 'first' })
                    reply(wsc, msg, { output: 'second' })
                    reply(wsc, { token: msg.token, _id: 'no-such-id', func: 'f' }, { output: 'stray' })
                    reply(wsc, msg, { output: { err: 'late' }, reject: true })
                },
            })
            let { wo } = await connect(f.url)
            assert.strictEqual(await wo.f(null), 'first')
            await wait(80)
            assert.strictEqual(await wo.f(null), 'first')
        })

        let junk = [
            ['非JSON', 'xxx'],
            ['null', 'null'],
            ['空陣列', '[]'],
            ['數字', '5'],
            ['字串', '"str"'],
            ['空字串', ''],
            ['缺_id', '{"output":"x"}'],
            ['_id為數字', '{"_id":123,"output":"x"}'],
            ['_id為null', '{"_id":null,"output":"x"}'],
            ['_id為物件', '{"_id":{"a":1},"output":"x"}'],
            ['_id為__proto__', '{"_id":"__proto__","output":"x"}'],
        ]
        junk.forEach(function([name, raw]) {
            it(`收到${name}之訊息: 忽略, 連線與後續呼叫不受影響`, async function() {
                let f = await serve({
                    ping: function(wsc, msg) {
                        wsc.send(raw)
                        reply(wsc, msg, { output: 'pong' })
                    },
                })
                let { wo, rec } = await connect(f.url)
                assert.strictEqual(await wo.ping(null), 'pong')
                assert.strictEqual(await wo.ping(null), 'pong')
                assert.strictEqual(rec.close.length, 0)
                assert.strictEqual(rec.error.length, 0)
            })
        })
    })


    describe('〈C3〉重連', function() {

        it('伺服器中斷連線: 通知close, 約1秒後通知reconn並重連, 重連後重新取得函數, 原wo仍可呼叫', async function() {
            let f = await serve({
                f: function(wsc, msg) {
                    reply(wsc, msg, { output: 'alive' })
                },
            })
            let { wo, rec } = await connect(f.url)
            assert.strictEqual(await wo.f(null), 'alive')
            f.terminateAll()
            await waitUntil(function() {
                return rec.close.length >= 1
            }, 'close callback')
            await waitUntil(function() {
                return rec.reconn.length >= 1
            }, 'reconn callback', 8000)
            assert.ok(rec.reconn[0] - rec.close[0] >= 900, `reconnect waits about 1s (got ${rec.reconn[0] - rec.close[0]}ms)`)
            await waitUntil(function() {
                return rec.open.length >= 2
            }, 'open again', 8000)
            await waitUntil(function() {
                return f.callsOf('getFuncs').length >= 2
            }, 'getFuncs again', 8000)
            assert.strictEqual(await wo.f(null), 'alive')
            assert.strictEqual(f.requests.length, 2)
        })

        it('連不上伺服器: 每約1秒重試, 通知error與close與reconn; 伺服器上線後連線成功並取得函數', async function() {
            let port = await freePort()
            let rec = { open: [], close: [], error: [], reconn: [] }
            let pm = new Client({
                url: `ws://127.0.0.1:${port}`,
                token: 'u',
                open: function() {
                    rec.open.push(Date.now())
                },
                close: function() {
                    rec.close.push(Date.now())
                },
                error: function(err) {
                    rec.error.push(err)
                },
                reconn: function() {
                    rec.reconn.push(Date.now())
                },
            })
            await waitUntil(function() {
                return rec.reconn.length >= 2
            }, 'two reconnect attempts', 10000)
            assert.ok(rec.error.length >= 1)
            assert.strictEqual(rec.error[0].code, 'ECONNREFUSED')
            assert.ok(rec.close.length >= 2)
            assert.ok(rec.reconn[1] - rec.reconn[0] >= 900, `retry interval about 1s (got ${rec.reconn[1] - rec.reconn[0]}ms)`)
            assert.strictEqual(rec.open.length, 0)
            let f = await startFixture(function(wsc) {
                wsc.on('message', function(m) {
                    let msg = JSON.parse(Buffer.from(m).toString('utf8'))
                    if (msg.func === 'getFuncs') {
                        wsc.send(funcsReply(msg, ['f']))
                    }
                    else {
                        reply(wsc, msg, { output: 'up' })
                    }
                })
            }, { port })
            fixtures.push(f)
            let st = await settle(pm, 8000)
            assert.strictEqual(st.state, 'resolved')
            assert.strictEqual(await st.value.f(null), 'up')
        })

        //failLog, 建立使用端並依序記錄error、close、reconn之事件與時刻(重連計時器由trackReconn於測試結束時清除)
        function failLog(url) {
            let log = []
            let at = {}
            function rec(name) {
                log.push(name)
                if (at[name] === undefined) {
                    at[name] = []
                }
                at[name].push(Date.now())
            }
            let pm = new Client({
                url,
                token: 'u',
                open: function() {
                    rec('open')
                },
                close: function() {
                    rec('close')
                },
                error: function() {
                    rec('error')
                },
                reconn: function() {
                    rec('reconn')
                },
            })
            return { pm, log, at }
        }

        //checkOneReconnPerFailure, 一次連線失敗恰觸發一次重連: 事件序列為(error, close, reconn)之循環(下層於error之後不再強制close, 由ws自行觸發close恰一次, 重連只掛在close), 且第k次重連不早於首次close後k秒
        function checkOneReconnPerFailure(r) {
            assert.deepStrictEqual(r.log.slice(0, 6), ['error', 'close', 'reconn', 'error', 'close', 'reconn'])
            let cyc = ['error', 'close', 'reconn']
            r.log.forEach(function(name, i) {
                assert.strictEqual(name, cyc[i % 3], `event #${i} follows the error, close, reconn cycle (log: ${r.log.join(',')})`)
            })
            assert.ok(r.at.reconn[0] - r.at.close[0] >= 900, `first reconnect waits about 1s (got ${r.at.reconn[0] - r.at.close[0]}ms)`)
            assert.ok(r.at.reconn[1] - r.at.close[0] >= 1900, `second reconnect comes about 2s after the first close (got ${r.at.reconn[1] - r.at.close[0]}ms)`)
            assert.ok(r.at.reconn[1] - r.at.reconn[0] >= 900, `reconnects are about 1s apart (got ${r.at.reconn[1] - r.at.reconn[0]}ms)`)
        }

        it('一次連線失敗(連線被拒)只觸發一次重連: error之後接close, 重連只由close觸發, 觀察窗跨過一次重連間隔', async function() {
            let port = await freePort()
            let r = failLog(`ws://127.0.0.1:${port}`)
            await waitUntil(function() {
                return r.at.reconn !== undefined && r.at.reconn.length >= 2
            }, 'two reconnect attempts', 10000)
            checkOneReconnPerFailure(r)
        })

        it('一次連線失敗(伺服端401拒絕握手)只觸發一次重連: error之後接close, 每次嘗試握手一次, 重連只由close觸發', async function() {
            let attempts = 0
            let denied = false
            let f = await startFixture(function() {}, {
                verifyClient: function(info, cb) {
                    attempts++
                    cb(denied, 401, 'Unauthorized')
                },
            })
            fixtures.push(f)
            let r = failLog(f.url)
            await waitUntil(function() {
                return r.at.reconn !== undefined && r.at.reconn.length >= 2
            }, 'two reconnect attempts', 10000)
            checkOneReconnPerFailure(r)
            assert.ok(attempts >= 2 && attempts <= r.at.reconn.length + 1, `each attempt handshakes once (attempts ${attempts}, reconn ${r.at.reconn.length})`)
        })

        //網址無法建立連線(下層回傳error物件): 無法解析、含非空片段(#frag; 僅尾端之空片段#可連)、相對網址、ws與wss以外之協定(ftp); 夾具伺服器開著而未收到任何握手, 證明確未連線
        let unusableUrls = [
            ['無法解析', function() {
                return 'not a url'
            }],
            ['含片段(#frag)', function(f) {
                return `${f.url}/p#frag`
            }],
            ['含查詢與片段', function(f) {
                return `${f.url}/p?x=1#frag`
            }],
            ['相對網址', function() {
                return '/relative'
            }],
            ['ftp協定', function(f) {
                return `ftp://127.0.0.1:${f.port}/`
            }],
        ]
        //首次建構即回error物件: 設定錯誤不會自癒(url於建構時讀一次), 建構所回傳之Promise以固定訊息reject(不回顯網址、無code)並停止重連(不起計時器、不呼叫reconn回呼、不呼叫其餘回呼); 連線被拒、握手被拒等走error與close事件者不受影響(上列〈C3〉兩案)
        unusableUrls.forEach(function([name, mk]) {
            it(`網址${name}(下層回傳error物件): 建構所回傳之Promise以固定訊息reject, 不連線(夾具未收到握手), 不起重連計時器, 不呼叫任何回呼`, async function() {
                let f = await serve({})
                let rec = { open: 0, close: 0, error: 0, reconn: 0 }
                let url = mk(f)
                let pm = new Client({
                    url,
                    open: function() {
                        rec.open++
                    },
                    close: function() {
                        rec.close++
                    },
                    error: function() {
                        rec.error++
                    },
                    reconn: function() {
                        rec.reconn++
                    },
                })
                assert.ok(pm instanceof Promise, 'a Promise is returned, not thrown')
                assert.strictEqual(guard.pending(), 0, 'no reconnect timer at construction')
                let st = await settle(pm, 2000)
                assert.strictEqual(st.state, 'rejected')
                assert.ok(st.error instanceof Error)
                assert.strictEqual(st.error.message, 'invalid opt.url: can not create a connection')
                assert.strictEqual(st.error.code, undefined, 'no code is added')
                assert.strictEqual(st.error.message.includes('frag'), false, 'the url is not echoed')

                //否定觀察窗: 其後仍無重連計時器、無回呼、夾具未收到握手
                await wait(150)
                assert.strictEqual(guard.pending(), 0)
                assert.deepStrictEqual(rec, { open: 0, close: 0, error: 0, reconn: 0 })
                assert.strictEqual(f.requests.length, 0, 'no handshake reaches the fixture')
            })
        })

        //逾過重連間隔(1秒)後仍0次reconn回呼: 以端到端之觀察補上無重連計時器之斷言(舊行為每約1秒一次)
        it('網址無法建立連線: 逾過1秒重連間隔後仍0次reconn回呼, 重連計時器仍為0', async function() {
            let f = await serve({})
            let rec = { reconn: 0 }
            let st = await settle(new Client({
                url: `${f.url}/p#frag`,
                reconn: function() {
                    rec.reconn++
                },
            }), 2000)
            assert.strictEqual(st.state, 'rejected')
            await wait(1300)
            assert.strictEqual(rec.reconn, 0)
            assert.strictEqual(guard.pending(), 0)
            assert.strictEqual(f.requests.length, 0)
        })

        //重連時才遇error物件或下層建構拋錯(公開API無法觸發: url於建立時讀一次, 重連時不變, 故以替身下層觸發): 只有首次建構(首次呼叫core)即遇者reject並停止重連, 其後遇之維持現行重連(不reject、不停止, 每約1秒通知reconn)
        describe('下層回傳error物件或建構拋錯(替身下層): 首次建構reject, 重連時維持現行重連', function() {
            let dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '_tmp', 'c3-later-error')
            let Mirror = null

            before(async function() {

                //使用端副本(受測原始碼, 只把下層之匯入來源換為同夾之替身下層; 其餘相依向上解析至本庫之node_modules)與替身下層
                fs.rmSync(dir, { recursive: true, force: true })
                fs.mkdirSync(dir, { recursive: true })
                let imp = `from 'w-websocket-client/src/WWebsocketClient.mjs'`
                let code = fs.readFileSync(srcFile('client'), 'utf8')
                assert.strictEqual(code.split(imp).length, 2, 'the import of the downstream appears exactly once in the tested source')
                fs.writeFileSync(path.join(dir, 'WComorWebsocketClient.mjs'), code.replace(imp, `from './comorWsStubWsc.mjs'`))
                fs.copyFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'tools', 'comorWsStubWsc.mjs'), path.join(dir, 'comorWsStubWsc.mjs'))
                Mirror = (await import(pathToFileURL(path.join(dir, 'WComorWebsocketClient.mjs')).href)).default
            })

            after(function() {
                delete globalThis.__cwStubPlan
                fs.rmSync(dir, { recursive: true, force: true })
                try {
                    fs.rmdirSync(path.dirname(dir)) //test/_tmp 已空才移除
                }
                catch (err) {
                    //非空(他測試使用中)或已不存在
                }
            })

            //首次建構之下層建構拋錯(真正之下層只對無效token拋錯而已被拒收, 公開API無法觸發, 故以替身): 同樣reject固定訊息(不回顯拋出之訊息、無code)並停止, 不起計時器、不通知任何回呼
            it('首次建構時下層建構拋錯: 建構所回傳之Promise以固定訊息reject(不回顯拋出之訊息), 不起重連計時器, 不呼叫任何回呼', async function() {
                globalThis.__cwStubPlan = { calls: 0, kinds: ['throw'] }
                let rec = { open: 0, close: 0, error: 0, reconn: 0 }
                let pm = new Mirror({
                    url: 'ws://127.0.0.1:1',
                    open: function() {
                        rec.open++
                    },
                    close: function() {
                        rec.close++
                    },
                    error: function() {
                        rec.error++
                    },
                    reconn: function() {
                        rec.reconn++
                    },
                })
                assert.ok(pm instanceof Promise, 'a Promise is returned, not thrown')
                assert.strictEqual(globalThis.__cwStubPlan.calls, 1)
                assert.strictEqual(guard.pending(), 0, 'no reconnect timer at construction')
                let st = await settle(pm, 2000)
                assert.strictEqual(st.state, 'rejected')
                assert.strictEqual(st.error.message, 'invalid opt.url: can not create a connection')
                assert.strictEqual(st.error.code, undefined, 'no code is added')
                assert.strictEqual(st.error.message.includes('SECRET-THROWN-3392'), false, 'the thrown message is not echoed')
                await wait(150)
                assert.strictEqual(guard.pending(), 0)
                assert.strictEqual(globalThis.__cwStubPlan.calls, 1, 'no retry')
                assert.deepStrictEqual(rec, { open: 0, close: 0, error: 0, reconn: 0 })
            })

            let cases = [
                ['已連線過之後之重連', 'error物件', ['connect', 'error'], 'resolved'],
                ['首次嘗試連線失敗(未曾open)之後之重連', 'error物件', ['refuse', 'error'], 'pending'],
                ['已連線過之後之重連', '下層建構拋錯', ['connect', 'throw'], 'resolved'],
            ]
            cases.forEach(function([name, what, kinds, mainState]) {
                it(`${name}遇${what}: 不reject亦不停止, 每約1秒通知reconn並再試`, async function() {
                    globalThis.__cwStubPlan = { calls: 0, kinds }
                    let rec = { reconn: [] }
                    let pm = new Mirror({
                        url: 'ws://127.0.0.1:1',
                        reconn: function() {
                            rec.reconn.push(Date.now())
                        },
                    })
                    assert.strictEqual(globalThis.__cwStubPlan.calls, 1, 'the first construction got a connection object')
                    await waitUntil(function() {
                        return rec.reconn.length >= 2
                    }, 'two reconnect attempts', 10000)
                    assert.ok(globalThis.__cwStubPlan.calls >= 3, `each reconnect builds again, the second one after an error object too (calls ${globalThis.__cwStubPlan.calls})`)
                    assert.ok(rec.reconn[1] - rec.reconn[0] >= 900, `retry interval about 1s (got ${rec.reconn[1] - rec.reconn[0]}ms)`)
                    if (mainState === 'resolved') {
                        let st = await settle(pm, 1000)
                        assert.strictEqual(st.state, 'resolved')

                        //重連遇error物件或建構拋錯後, 連線物件已歸零: 其間之呼叫立即以尚未連線拒絕(不把error物件誤當連線而走到送出)
                        let r = await settle(st.value.f(null), 1000)
                        assert.strictEqual(r.state, 'rejected')
                        assert.strictEqual(r.error.code, 'W_COMOR_DISCONNECTED')
                        assert.strictEqual(r.error.message, 'client is disconnected, can not call: f')
                    }
                    else {
                        assert.strictEqual(await stillPending(pm, 100), true, 'never connected, the main Promise is not rejected')
                    }
                })
            })
        })

        //重連只重組一次網址: 特殊字元token與含路徑、既有查詢之url, 重連後握手網址與首次逐位相同(只編碼一次、既有token仍被取代), 其後之訊息帶原值
        it('重連後握手網址與訊息之token不變: 特殊字元token與含路徑及既有查詢之url, 重連後握手網址同首次, 每則訊息帶原值', async function() {
            let tk = 'a b+中%41&x=1'
            let f = await serve({
                echo: function(wsc, msg) {
                    reply(wsc, msg, { output: msg.token })
                },
            })
            let { wo, rec } = await connect(`${f.url}/api?x=1&token=old`, { token: tk })
            let expected = `/api?x=1&token=${encodeURIComponent(tk)}`
            assert.strictEqual(await wo.echo(null), tk)
            f.terminateAll()
            await waitUntil(function() {
                return rec.open.length >= 2
            }, 'open again', 8000)
            await waitUntil(function() {
                return f.callsOf('getFuncs').length >= 2
            }, 'getFuncs again', 8000)
            assert.deepStrictEqual(f.requests, [expected, expected])
            assert.strictEqual(await wo.echo(null), tk)
            assert.ok(f.msgs.length >= 4)
            for (let m of f.msgs) {
                assert.strictEqual(m.token, tk, 'every message, before and after the reconnect, carries the raw token')
            }
        })
    })


    describe('〈C4〉函數綁定(getFuncs之回覆)', function() {

        it('函數名稱含點號者綁為巢狀物件, 呼叫時送出完整名稱', async function() {
            let f = await serve({
                'grp.add': function(wsc, msg) {
                    reply(wsc, msg, { output: msg.input.a + msg.input.b })
                },
                'a.b.c': function(wsc, msg) {
                    reply(wsc, msg, { output: 'deep' })
                },
                'top': function(wsc, msg) {
                    reply(wsc, msg, { output: 'top' })
                },
            })
            let { wo } = await connect(f.url)
            assert.deepStrictEqual(Object.keys(wo).sort(), ['a', 'grp', 'top'])
            assert.strictEqual(await wo.grp.add({ a: 1, b: 2 }), 3)
            assert.strictEqual(await wo.a.b.c(null), 'deep')
            assert.strictEqual(await wo.top(null), 'top')
            assert.deepStrictEqual(f.callsOf('a.b.c').length, 1)
        })

        let notArr = [['字串', 'abc'], ['類陣列物件', { length: 1, 0: 'a' }], ['數字', 5], ['true', true], ['物件', { a: 1 }]]
        notArr.forEach(function([name, v]) {
            it(`funcs為${name}(非陣列): 不綁定, 不落定; 之後收到合法之funcs才綁定`, async function() {
                let sent = 0
                let f = await serve({}, function(wsc, msg) {
                    sent++
                    wsc.send(JSON.stringify({ token: msg.token, _id: msg._id, func: 'getFuncs', output: { sys: 'sys', funcs: v } }))
                })
                let pm = new Client({ url: f.url, token: 'u' })
                await waitUntil(function() {
                    return sent >= 1
                }, 'getFuncs answered')
                assert.strictEqual(await stillPending(pm, 300), true, 'the funcs list is not an array, so nothing is bound')
                f.clients[0].send(funcsReply({ token: 'u', _id: 'x', func: 'getFuncs' }, ['ok']))
                let st = await settle(pm, 3000)
                assert.strictEqual(st.state, 'resolved')
                assert.deepStrictEqual(Object.keys(st.value), ['ok'])
            })
        })

        it('funcs之成員非非空字串者(數字、null、物件、陣列、空字串)略過, 其餘照綁', async function() {
            let f = await serve({}, function(wsc, msg) {
                wsc.send(funcsReply(msg, ['ok', 5, null, {}, [], '', 'grp.x', true]))
            })
            let { wo } = await connect(f.url)
            assert.deepStrictEqual(Object.keys(wo).sort(), ['grp', 'ok'])
            assert.strictEqual(typeof wo.ok, 'function')
            assert.strictEqual(typeof wo.grp.x, 'function')
        })

        it('funcs含相互衝突之路徑(a[0]之後a.length會使陣列長度設定拋錯): 略過無法綁定者, 其餘照綁, 主Promise落定, 不使行程出現未捕捉例外', async function() {
            let f = await serve({}, function(wsc, msg) {
                wsc.send(funcsReply(msg, ['a[0]', 'a.length', 'ok']))
            })
            let { wo } = await connect(f.url)
            assert.strictEqual(typeof wo.ok, 'function')
            assert.ok(Array.isArray(wo.a), 'the first path is bound as an array element')
            assert.strictEqual(typeof wo.a[0], 'function')
        })

        it('funcs為空陣列: 綁定為空物件並落定', async function() {
            let f = await serve({}, [])
            let { wo } = await connect(f.url)
            assert.deepStrictEqual(Object.keys(wo), [])
        })

        it('funcs含__proto__與constructor路徑: 不汙染Object.prototype', async function() {
            let f = await serve({}, function(wsc, msg) {
                wsc.send(funcsReply(msg, ['__proto__.polluted', 'constructor.prototype.polluted2', 'ok']))
            })
            let { wo } = await connect(f.url)
            assert.strictEqual({}.polluted, undefined)
            assert.strictEqual({}.polluted2, undefined)
            assert.strictEqual(typeof wo.ok, 'function')
        })

        it('getFuncs以拒絕回覆(reject為true): 通知opt.error, 不成為未處理之rejection, 主Promise不落定', async function() {
            let f = await serve({}, function(wsc, msg) {
                wsc.send(JSON.stringify({ token: msg.token, _id: msg._id, func: 'getFuncs', output: { err: 'list failed' }, reject: true }))
            })
            let rec = []
            let pm = new Client({
                url: f.url,
                token: 'u',
                error: function(err) {
                    rec.push(err)
                },
            })
            await waitUntil(function() {
                return rec.length >= 1
            }, 'error callback')
            assert.strictEqual(rec[0].code, 'W_COMOR_REMOTE_ERROR')
            assert.strictEqual(rec[0].message, 'list failed')
            assert.strictEqual(await stillPending(pm, 200), true)
        })
    })


    describe('〈C5〉回呼', function() {

        let notFns = [['字串', 'x'], ['數字', 5], ['物件', {}], ['true', true], ['陣列', []]]
        notFns.forEach(function([name, v]) {
            it(`open、close、error、reconn皆為${name}: 忽略, 連線、呼叫與重連照常`, async function() {
                let f = await serve({
                    f: function(wsc, msg) {
                        reply(wsc, msg, { output: 'ok' })
                    },
                })
                let st = await settle(new Client({ url: f.url, token: 'u', open: v, close: v, error: v, reconn: v }), 6000)
                assert.strictEqual(st.state, 'resolved')
                assert.strictEqual(await st.value.f(null), 'ok')
                f.terminateAll()
                await waitUntil(function() {
                    return f.requests.length >= 2
                }, 'reconnected', 8000)
                await waitUntil(function() {
                    return f.callsOf('getFuncs').length >= 2
                }, 'getFuncs again', 8000)
                assert.strictEqual(await st.value.f(null), 'ok')
            })
        })

        it('只給部分回呼: 其餘略過', async function() {
            let f = await serve({})
            let n = 0
            let st = await settle(new Client({
                url: f.url,
                open: function() {
                    n++
                },
            }), 6000)
            assert.strictEqual(st.state, 'resolved')
            assert.strictEqual(n, 1)
        })
    })


    describe('〈C6〉與本套件伺服器之端對端', function() {

        async function boot(cfg = {}, ovr = {}) {
            let srv = await startChild(cfg, ovr)
            await srv.ready()
            return srv
        }

        it('依token計算之函數清單: guest只得pub, 一般token得全部', async function() {
            let srv = await boot()
            let g = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'guest' })
            assert.deepStrictEqual(Object.keys(g.wo), ['pub'])
            assert.strictEqual(g.wo.adm, undefined)
            assert.strictEqual(await g.wo.pub(null), 'pub')
            let u = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            assert.strictEqual(typeof u.wo.adm, 'function')
            assert.strictEqual(typeof u.wo.grp.add, 'function')
            assert.strictEqual(await u.wo.adm(null), 'ADMIN-RAN')
            assert.strictEqual(await u.wo.grp.add({ a: 2, b: 5 }), 7)
        })

        let falsy = [['zero', 0], ['no', false], ['empty', ''], ['nul', null], ['undef', undefined]]
        falsy.forEach(function([fn, v]) {
            it(`伺服器端函數${fn}回傳${String(v === undefined ? 'undefined' : JSON.stringify(v))}: 使用者端原樣resolve`, async function() {
                let srv = await boot()
                let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
                let st = await settle(wo[fn](null))
                assert.strictEqual(st.state, 'resolved')
                assert.strictEqual(st.value, v)
            })
        })

        it('伺服器端函數失敗: 以REMOTE_ERROR拒絕, 帶remoteName與remoteCode', async function() {
            let srv = await boot()
            let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            let a = await settle(wo.boom(null))
            assert.strictEqual(a.state, 'rejected')
            assert.strictEqual(a.error.code, 'W_COMOR_REMOTE_ERROR')
            assert.strictEqual(a.error.message, 'func failed')
            assert.strictEqual(a.error.remoteName, 'Error')
            let b = await settle(wo.boomCode(null))
            assert.strictEqual(b.error.message, 'coded failure')
            assert.strictEqual(b.error.remoteName, 'CodedError')
            assert.strictEqual(b.error.remoteCode, 'E_CODED')
            let c = await settle(wo.boomCodeNum(null))
            assert.strictEqual(c.error.remoteCode, 42)
            let d = await settle(wo.boomStr(null))
            assert.strictEqual(d.state, 'rejected')
            assert.strictEqual(d.error.message, 'plain string failure')
            for (let name of ['boomSync', 'boomObj', 'boomNull', 'boomUndef', 'boomNum', 'boomEmptyMsg', 'boomHostileStr', 'boomGetter', 'boomProxy']) {
                let st = await settle(wo[name](null))
                assert.strictEqual(st.state, 'rejected', name)
                assert.strictEqual(st.error.code, 'W_COMOR_REMOTE_ERROR', name)
                assert.strictEqual(typeof st.error.message, 'string', name)
            }
        })

        it('伺服器端錯誤訊息內之憑證已被遮蔽, 使用者端收到者不含密碼', async function() {
            let srv = await boot()
            let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            let st = await settle(wo.boomMsg({ msg: 'login failed for postgres://user1:Pa55w0rdX@h:5432/d' }))
            assert.strictEqual(st.state, 'rejected')
            assert.strictEqual(st.error.message.includes('Pa55w0rdX'), false)
            assert.ok(st.error.message.startsWith('login failed for postgres://'))
        })

        it('伺服器端結果無法序列化: 使用者端以固定訊息拒絕, 不懸置', async function() {
            let srv = await boot()
            let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            for (let name of ['big', 'circ', 'hostileOut']) {
                let st = await settle(wo[name](null))
                assert.strictEqual(st.state, 'rejected', name)
                assert.strictEqual(st.error.code, 'W_COMOR_REMOTE_ERROR', name)
                assert.strictEqual(st.error.message, 'can not serialize output', name)
            }
            assert.strictEqual(await wo.pub(null), 'pub')
        })

        it('函數丟出或拒絕之值經伺服器端cvErr轉換: 以REMOTE_ERROR拒絕, 訊息、remoteName與remoteCode同轉換結果', async function() {
            let srv = await boot({ extra: 'conv' })
            let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            //[函數名稱, message, remoteName, remoteCode]; undefined為不帶該屬性
            let rows = [
                ['boomFn', '[Function]'],
                ['boomArrow', '[Function]'],
                ['boomClass', '[Function]'],
                ['boomMsgFn', '[Function]'],
                ['boomCred', 'connect mongodb://***@db.local/x', 'Error'],
                ['boomCredJson', '{"url":"mongodb://***@db.local/x"}'],
                ['boomObjMsg', 'm'],
                ['boomCodeEmpty', 'coded', 'Error'],
                ['boomCodeNaN', 'coded', 'Error'],
                ['boomCodeInf', 'coded', 'Error'],
                ['boomCodeNegInf', 'coded', 'Error'],
                ['boomCodeZero', 'coded', 'Error', 0],
                ['boomVm', 'vm realm failure', 'RangeError'],
                ['boomBool', 'true'],
                ['boomArr', '[1,2]'],
                ['boomEmptyStr', 'unknown error'],
                ['boomNaN', 'NaN'],
                ['boomCircThrow', '{"a":1,"self":"[Circular]"}'],
            ]
            for (let [name, message, remoteName, remoteCode] of rows) {
                let st = await settle(wo[name](null))
                assert.strictEqual(st.state, 'rejected', name)
                assert.strictEqual(st.error.code, 'W_COMOR_REMOTE_ERROR', name)
                assert.strictEqual(st.error.message, message, name)
                assert.strictEqual(st.error.remoteName, remoteName, name)
                assert.strictEqual('remoteName' in st.error, remoteName !== undefined, name)
                assert.strictEqual(st.error.remoteCode, remoteCode, name)
                assert.strictEqual('remoteCode' in st.error, remoteCode !== undefined, name)
            }
        })

        it('伺服器端回傳值無法傳輸(函數、Symbol、toJSON回undefined、含BigInt、toJSON拋錯): 以固定訊息拒絕, 不懸置, 其後呼叫照常', async function() {
            let srv = await boot({ extra: 'conv' })
            let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            for (let name of ['fnOut', 'classOut', 'symOut', 'toJsonUndefOut', 'toJsonFnOut', 'bigNestedOut', 'toJsonGetterThrowOut']) {
                let st = await settle(wo[name](null))
                assert.strictEqual(st.state, 'rejected', name)
                assert.strictEqual(st.error.code, 'W_COMOR_REMOTE_ERROR', name)
                assert.strictEqual(st.error.message, 'can not serialize output', name)
            }
            assert.strictEqual(await wo.pub(null), 'pub')
        })

        it('伺服器端回傳值之其餘(Date、toJSON有值或為null、巢狀函數成員): 原樣resolve', async function() {
            let srv = await boot({ extra: 'conv' })
            let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            assert.strictEqual(await wo.dateOut(null), '1970-01-01T00:00:00.000Z')
            assert.deepStrictEqual(await wo.toJsonValOut(null), { k: 1 })
            assert.strictEqual(await wo.toJsonNullOut(null), null)
            assert.deepStrictEqual(await wo.fnMemberOut(null), { b: 1 })
        })

        ;[['undefined', { $ref: 'undefined' }], ['null', null]].forEach(function([name, v]) {
            it(`伺服器端opt為${name}: 使用者端可連線並取得空函數清單`, async function() {
                let srv = await boot({ rawOpt: v })
                let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
                assert.deepStrictEqual(wo, {})
            })
        })

        it('並行多筆呼叫(回覆亂序): 各自得到自己之結果', async function() {
            let srv = await boot()
            let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            let ps = []
            for (let i = 0; i < 30; i++) {
                ps.push(wo.slow({ ms: (30 - i) * 5, v: i }))
                ps.push(wo.grp.add({ a: i, b: 1000 }))
            }
            let rs = await Promise.all(ps)
            for (let i = 0; i < 30; i++) {
                assert.strictEqual(rs[2 * i], i)
                assert.strictEqual(rs[2 * i + 1], i + 1000)
            }
        })

        let tokens = ['a=b&c%20+d 中', '日本語=&%+ 😀', '100%']
        tokens.forEach(function(t) {
            it(`token "${t}": 伺服器於握手與每則訊息之authenticate皆收到同一原值`, async function() {
                let srv = await boot()
                let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: t })
                assert.strictEqual(await wo.grp.add({ a: 1, b: 1 }), 2)
                await waitUntil(function() {
                    return srv.count(function(e) {
                        return e.ev === 'auth'
                    }) >= 3
                }, 'handshake, getFuncs and call each authenticated')
                let auths = srv.events.filter(function(e) {
                    return e.ev === 'auth'
                })
                for (let a of auths) {
                    assert.strictEqual(a.token, t)
                }
            })
        })

        //url含路徑與既有查詢(含舊token參數): 伺服器以getTokenFromUrl取得之token(經authenticate觀察)於握手與每則訊息皆為原值, 與url不含路徑者相同
        let tokensPath = ['a b', 'a+b', 'a&b', '#', '%', '=', '/', '?', '中文', '😀', 'a=b&c%20+d 中', '日本語=&%+ 😀', '100%', '%41', 'x=1&token=2', ' lead', 'trail ']
        let suffixes = ['', '/api', '/api?x=1', '/api?x=1&token=old&y=2', '?token=old']
        tokensPath.forEach(function(t) {
            it(`token "${t}": url含路徑與既有查詢(${suffixes.map((s) => s === '' ? '無' : s).join(' ')}), 伺服器於握手與每則訊息之authenticate皆收到同一原值`, async function() {
                let srv = await boot()
                for (let suffix of suffixes) {
                    let n0 = srv.count(function(e) {
                        return e.ev === 'auth'
                    })
                    let { wo } = await connect(`ws://127.0.0.1:${srv.port}${suffix}`, { token: t })
                    assert.strictEqual(await wo.grp.add({ a: 1, b: 1 }), 2)
                    await waitUntil(function() {
                        return srv.count(function(e) {
                            return e.ev === 'auth'
                        }) >= n0 + 3
                    }, `handshake, getFuncs and call each authenticated (${suffix})`)
                }
                let auths = srv.events.filter(function(e) {
                    return e.ev === 'auth'
                })
                assert.ok(auths.length >= 3 * suffixes.length)
                for (let a of auths) {
                    assert.strictEqual(a.token, t)
                }
            })
        })

        it('驗證失敗之token: 握手被拒, 通知error, 不取得函數(主Promise不落定), 不執行函數', async function() {
            let srv = await boot()
            let rec = []
            let pm = new Client({
                url: `ws://127.0.0.1:${srv.port}`,
                token: 'denied',
                error: function(err) {
                    rec.push(err)
                },
            })
            await waitUntil(function() {
                return rec.length >= 1
            }, 'error callback', 8000)
            assert.ok(/401/.test(rec[0].message), `the handshake is rejected with 401 (got ${rec[0].message})`)
            assert.strictEqual(await stillPending(pm, 300), true)
            assert.strictEqual(srv.count(function(e) {
                return e.ev === 'call'
            }), 0)
            assert.ok(srv.alive())
        })

        it('伺服器之authenticate拋錯或reject: 同為握手被拒, 伺服器行程不結束', async function() {
            let srv = await boot()
            for (let t of ['syncthrow', 'rej', 'rejnull', 'bad', 'nonpm-true']) {
                let rec = []
                let pm = new Client({
                    url: `ws://127.0.0.1:${srv.port}`,
                    token: t,
                    error: function(err) {
                        rec.push(err)
                    },
                })
                await waitUntil(function() {
                    return rec.length >= 1
                }, `error callback (${t})`, 8000)
                assert.ok(/401/.test(rec[0].message), t)
                assert.strictEqual(await stillPending(pm, 100), true)
            }
            let { wo } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            assert.strictEqual(await wo.pub(null), 'pub')
            assert.ok(srv.alive())
        })

        it('呼叫之訊息超過伺服器之接收上限: 連線被伺服器關閉, 進行中之呼叫以DISCONNECTED拒絕(不懸置), 重連後照常', async function() {
            let srv = await boot({ opt: { maxMessageBytes: 2048 } })
            let { wo, rec } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            assert.deepStrictEqual(await wo.echo({ s: 'ok' }), { s: 'ok' })
            let st = await settle(wo.echo({ s: 'x'.repeat(5000) }), 5000)
            assert.strictEqual(st.state, 'rejected')
            assert.strictEqual(st.error.code, 'W_COMOR_DISCONNECTED')
            await waitUntil(function() {
                return rec.open.length >= 2
            }, 'reconnected', 8000)
            assert.deepStrictEqual(await wo.echo({ s: 'again' }), { s: 'again' })
            assert.ok(srv.alive())
        })

        it('伺服器行程結束後於同一埠重啟: 使用者端自動重連, 進行中之呼叫以DISCONNECTED拒絕, 原wo可繼續呼叫', async function() {
            let srv = await boot()
            let { wo, rec } = await connect(`ws://127.0.0.1:${srv.port}`, { token: 'usr' })
            assert.strictEqual(await wo.pub(null), 'pub')
            let inflightP = settle(wo.slow({ ms: 20000, v: 'never' }), 8000)
            await wait(100)
            srv.child.kill()
            await srv.exited
            let st = await inflightP
            assert.strictEqual(st.state, 'rejected')
            assert.strictEqual(st.error.code, 'W_COMOR_DISCONNECTED')
            await waitUntil(function() {
                return rec.close.length >= 1
            }, 'close callback')
            let st2 = await settle(wo.pub(null), 1000)
            assert.strictEqual(st2.state, 'rejected')
            assert.strictEqual(st2.error.code, 'W_COMOR_DISCONNECTED')
            let srv2 = await boot({}, { port: srv.port })
            await waitUntil(function() {
                return rec.open.length >= 2
            }, 'reconnected to the restarted server', 12000)
            await waitUntil(function() {
                return srv2.count(function(e) {
                    return e.ev === 'auth'
                }) >= 2
            }, 'getFuncs on the restarted server', 8000)
            assert.strictEqual(await wo.pub(null), 'pub')
        })
    })
})
