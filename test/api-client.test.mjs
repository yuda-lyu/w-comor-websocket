//api層: 本套件使用者端(於本程序內建立, 只連127.0.0.1之夾具伺服器或子行程伺服器)之連線設定、呼叫落定、重連與函數綁定
//案名前綴對應規則帳本(sgud/rule/rulebook_client.md): 〈C1〉連線設定 〈C2〉呼叫必落定 〈C3〉重連 〈C4〉函數綁定 〈C5〉回呼 〈C6〉與本套件伺服器之端對端
//本檔各案不呼叫使用者端之close()(關閉之各案見api-client-close.test.mjs): 每個測試結束時由trackReconn清除其1秒重連計時器並暫停排程, 夾具伺服器隨之關閉, 使行程能自然結束
import os from 'os'
import assert from 'assert'
import { inspect } from 'util'
import attempt from 'lodash-es/attempt.js'
import isError from 'lodash-es/isError.js'
import toPath from 'lodash-es/toPath.js'
import {
    loadClient, startFixture, serve, closeFixtures, reply, funcsReply, makeMirror, startChild, runChild, killAll, freePort, WebSocket,
    wait, waitUntil, yieldLoop, watchUnhandled, spyEvem, spyHttpRequest, spyPendings, trackReconn, settle, stillPending
} from './tools/comorWsTools.mjs'
import { bindNames, runNames, bindInChild } from './tools/comorWsBind.mjs'


let Client = null
let guard = null
let uw = null
let leaks = []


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
        await closeFixtures()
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

        //給了而無效者之收拒見api-client-close.test.mjs
        let unsetUrls = [['未給', undefined], ['null', null]]
        unsetUrls.forEach(function([name, v]) {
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

        it('opt.debug為true時: 無效之四個回呼與未宣告之鍵各以固定詞彙警告(不含傳入之值); token與url給了而無效不屬警告而是reject, 不經funLog', async function() {

            //同一tag與key每個行程只警告一次, 故本案須為本檔唯一以debug為true建立使用端者
            let f = await serve({})
            let spy = spyHttpRequest(f.port)
            let msgs = []
            try {

                //token與url無效(strict)者reject, 其前不輸出任何警告(兩者先於其他鍵讀取, 不消耗其他鍵之警告額度)
                for (let [extra, message] of [
                    [{ url: 5, token: String.fromCharCode(0xD800) }, 'invalid opt.token: must be a non-empty well-formed string'],
                    [{ url: 5 }, 'invalid opt.url: must be a non-empty string'],
                ]) {
                    let bad = await settle(new Client(Object.assign({
                        debug: true,
                        funLog: function(m) {
                            msgs.push(m)
                        },
                    }, extra)), 2000)
                    assert.strictEqual(bad.state, 'rejected')
                    assert.strictEqual(bad.error.message, message)
                    assert.deepStrictEqual(msgs, [])
                }

                let st = await settle(new Client({
                    urls: secret,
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
                `${tag} invalid opt.urls: unknown option, ignored`,
                `${tag} invalid opt.open: must be a function, using default none`,
                `${tag} invalid opt.close: must be a function, using default none`,
                `${tag} invalid opt.error: must be a function, using default none`,
                `${tag} invalid opt.reconn: must be a function, using default none`,
            ])
            assert.strictEqual(msgs.join('\n').includes(secret), false)
        })
    })


    //網址只解析一次, 檢查所得之主機即連線之主機: 各網址於子行程建立使用端, 攔下連線而不連出; Node.js用ws, 瀏覽器用下層之瀏覽器建置檔與替身WebSocket
    describe('〈C1〉opt.url之收受與實際連往之處', function() {
        let MSG = 'invalid opt.url: can not create a connection'
        let seg = 'a'.repeat(63)

        //收受: [網址, 應開啟之網址]; token為T
        let accepted = [
            ['ws://srv', 'ws://srv/?token=T'],
            ['wss://srv', 'wss://srv/?token=T'],
            ['WS://SRV:80/a', 'ws://srv/a?token=T'],
            ['Wss://srv:443/a', 'wss://srv/a?token=T'],
            ['ws://srv:65535', 'ws://srv:65535/?token=T'],
            [' ws://srv:1 ', 'ws://srv:1/?token=T'],
            ['\t\r\n\u3000\ufeffws://srv:1/a \t', 'ws://srv:1/a?token=T'],
            ['ws://srv:1/a%0A%20b?x=%00', 'ws://srv:1/a%0A%20b?x=%00&token=T'],
            ['ws://s_r-v.example.:1', 'ws://s_r-v.example.:1/?token=T'],

            //只有尾端一個#者沒有片段
            ['ws://srv:1#', 'ws://srv:1/?token=T'],
            ['wss://srv/a?x=1#', 'wss://srv/a?x=1&token=T'],

            //主機以解析後之形式判斷與連線
            ['ws://中文.example:1', 'ws://xn--fiq228c.example:1/?token=T'],
            ['ws://ＳＲＶ:1', 'ws://srv:1/?token=T'],
            ['ws://s%72v:1', 'ws://srv:1/?token=T'],
            ['ws://１２７.0.0.1:1', 'ws://127.0.0.1:1/?token=T'],
            ['ws://[::1]:1', 'ws://[::1]:1/?token=T'],
            ['wss://[0:0:0:0:0:0:0:1]/x?y=2', 'wss://[::1]/x?y=2&token=T'],

            //主機之長度上限: 各段63, 總長253
            [`ws://${seg}:1`, `ws://${seg}:1/?token=T`],
            [`ws://${seg}.${seg}.${seg}.${'b'.repeat(61)}:1`, `ws://${seg}.${seg}.${seg}.${'b'.repeat(61)}:1/?token=T`],

            //主機以外之各部分不限字元, 照常送出
            ['ws://u$:p,z@srv:1', 'ws://u$:p,z@srv:1/?token=T'],
            ['ws://srv:1/$a,b;c/{d}?q=~*&token=old&r=$x', 'ws://srv:1/$a,b;c/%7Bd%7D?q=~*&r=$x&token=T'],
        ]

        //拒收
        let refused = [
            //協定不是ws與wss, 含漏寫協定
            ...['http', 'https', 'HTTP', 'ftp', 'file', 'mqtt', 'ws+unix', 'wss+unix', 'wsx', 'wsss', 'xws', 'w', 's'].map((v) => `${v}://srv:1/x`),
            'ws+unix:///x/y', 'ws+unix:/x/y:/api', 'srv:1', 'localhost:8080', '//srv:1', '/x', 'not a url', ' ',

            //無法解析
            'ws://', 'ws:///', 'ws://:80', 'ws://srv:65536', 'ws://srv:1x', 'ws://a b:1', 'ws://[::1', 'ws://[1::zz]:1',

            //協定後之斜線不是兩個
            'ws:srv:1', 'ws:/srv:1', 'ws:///srv:1', 'ws:///api', 'ws:////srv', 'wss:///srv', 'ws:\\\\srv:1', 'ws:/\\srv:1', 'ws://\\srv:1', 'ws:/\t/srv:1', 'ws://\t/srv:1',

            //去頭尾空白後任何一處含空白、控制字元或格式字元: 各處各一
            ...[' ', '\t', '\n', '\r', '\v', '\f', '\u00a0', '\u2028', '\u3000', '\ufeff', '\0', '\x01', '\x1f', '\x7f', '\x85', '\x9f', '\u200b', '\u00ad', '\u2060', '\u200d', '\u202e'].flatMap((v) => [`w${v}s://srv:1`, `ws:/${v}/srv:1`, `ws://${v}srv:1`, `ws://s${v}rv:1`, `ws://srv${v}:1`, `ws://srv:${v}1`, `ws://srv:1${v}/`, `ws://u${v}:p@srv:1`, `ws://srv:1/a${v}b`, `ws://srv:1/?a${v}b`, `ws://[::${v}1]:1`]),

            //主機含不收之字元: 起首、中段、結尾
            ...['{', '}', '"', '\'', '`', ';', '!', '$', '&', '(', ')', '*', ',', '=', '~', '+'].flatMap((v) => [`ws://${v}srv:1`, `wss://s${v}rv:1`, `ws://srv${v}:1`]),
            'ws://$host:1', `ws://\${host}:1`, 'ws://srv1,srv2:1',

            //主機過長: 單段64, 總長254
            `ws://${'a'.repeat(64)}:1`, `ws://srv.${'a'.repeat(64)}.x:1`, `ws://${'a'.repeat(300)}:1`, `ws://${seg}.${seg}.${seg}.${'b'.repeat(62)}:1`,

            //埠為0
            'ws://srv:0', 'wss://srv:00/x',
        ]

        for (let mode of ['node', 'browser']) {
            describe(mode === 'node' ? 'Node.js' : '瀏覽器(下層之瀏覽器建置檔加替身WebSocket)', function() {
                let r = null

                before(async function() {
                    r = await runChild('comorWsUrlChild.mjs', [mode, JSON.stringify([...accepted.map((v) => v[0]), ...refused]), '20000'])
                })

                it(`${accepted.length}種可用之網址: 連往所寫之主機、埠、路徑與查詢(主機為IPv6者亦同), 只開啟一次`, function() {
                    let expected = accepted.map(function([url, open]) {
                        let u = new URL(open)
                        let secure = u.protocol === 'wss:'
                        let o = {
                            secure,
                            ipc: null,
                            host: mode === 'node' ? u.hostname.replace(/^\[|\]$/g, '') : u.hostname, //ws交給net之IPv6位址不帶方括號
                            port: u.port || (secure ? '443' : '80'),
                            path: u.pathname + u.search,
                            auth: u.username ? `${u.username}:${u.password}` : null,
                        }
                        return { url, opened: [o], err: null }
                    })
                    assert.deepStrictEqual(r.rows.slice(0, accepted.length).map(({ url, opened, err }) => ({ url, opened, err })), expected)
                })

                it(`${refused.length}種不可用之網址(協定、斜線數、空白與控制字元及格式字元、主機之字元與長度、埠0、無法解析): 建構所回傳之Promise以固定訊息reject, 不連線、不起計時器、不讀其餘之鍵`, function() {
                    let expected = refused.map(function(url) {
                        return { url, opened: [], err: MSG, timers: 0, reads: [] }
                    })
                    assert.deepStrictEqual(r.rows.slice(accepted.length), expected)
                })

                it('固定種子之隨機網址20000筆: 開啟者之協定、主機、埠、路徑與查詢皆與該網址以URL解析所得相同, 收拒皆符規則', function() {
                    assert.deepStrictEqual(r.stat.diffs, [])
                    assert.deepStrictEqual(r.stat.odds, [])
                    assert.strictEqual(r.stat.opened + r.stat.refused, 20000)
                    assert.ok(r.stat.opened >= 1000 && r.stat.refused >= 1000, `both kinds are covered (${r.stat.opened}, ${r.stat.refused})`)
                })
            })
        }
    })


    describe('〈C2〉收到之訊息以型別判定, 不看執行環境', function() {

        it('Web Worker(沒有window與Buffer): 取得函數並可呼叫, 先收到之二進位框略過, 沒有未捕捉之錯誤', async function() {
            let f = await startFixture(function(wsc) {
                wsc.send(Buffer.from([1, 2, 3]))
                wsc.on('message', function(m) {
                    let msg = JSON.parse(m.toString())
                    if (msg.func === 'getFuncs') {
                        wsc.send(funcsReply(msg, ['f']))
                        return
                    }
                    reply(wsc, msg, { output: msg.input + 1 })
                })
            })
            let r = await runChild('comorWsWorkerChild.mjs', [f.url])
            assert.deepStrictEqual(r, { buffer: 'undefined', st: 'resolved', funcs: ['f'], value: 2, calls: ['open'], errs: [] })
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
            ['output為null', null, 'unknown error', false, false],
            ['output無err', {}, 'unknown error', false, false],
            ['code為數字0(有值)', { err: 'x', code: 0 }, 'x', false, true],
            ['err為轉字串會拋錯之物件(自帶非函數之toString)', { err: { toString: 1 }, name: 'N' }, '{"toString":1}', true, false],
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
            }],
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
            }],
            ['toJSON拋出不帶message之值', function() {
                return {
                    toJSON() {
                        // eslint-disable-next-line no-throw-literal
                        throw {}
                    },
                }
            }],
        ]
        bads.forEach(function([name, mkInput]) {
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
                    assert.strictEqual(st.error.message, 'can not serialize input', '固定訊息, 不含原生錯誤訊息')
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
                assert.strictEqual(st.error.message, 'can not send: throws', '固定訊息, 不含原生錯誤訊息')
                let st2 = await settle(wo.throwsBare(null))
                assert.strictEqual(st2.state, 'rejected')
                assert.strictEqual(st2.error.code, 'W_COMOR_INVALID_INPUT')
                assert.strictEqual(st2.error.message, 'can not send: throwsBare')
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
                assert.strictEqual(st.error.message, 'can not send: cbfail')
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

        it('重連後於opt.open內呼叫先前取得之函數即成功, 不待重新取得名單', async function() {
            let f = await serve({
                f: function(wsc, msg) {
                    reply(wsc, msg, { output: 'alive' })
                },
            })
            let wo = null
            let opens = 0
            let st = null
            let open = function() {
                opens++
                if (opens === 2) {
                    st = settle(wo.f(null))
                }
            }
            wo = (await connect(f.url, { open })).wo
            f.terminateAll()
            await waitUntil(function() {
                return st !== null
            }, 'open again', 8000)
            assert.strictEqual((await st).value, 'alive')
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
            await startFixture(function(wsc) {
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
            let r = failLog(f.url)
            await waitUntil(function() {
                return r.at.reconn !== undefined && r.at.reconn.length >= 2
            }, 'two reconnect attempts', 10000)
            checkOneReconnPerFailure(r)
            assert.ok(attempts >= 2 && attempts <= r.at.reconn.length + 1, `each attempt handshakes once (attempts ${attempts}, reconn ${r.at.reconn.length})`)
        })

        //網址無法建立連線: 無法解析、相對網址、ws與wss以外之協定、主機不可用者於讀取時即拒; 含非空片段者(#frag; 僅尾端之空片段#可連)由下層回傳error物件; 夾具伺服器開著而未收到任何握手, 證明確未連線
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
            ['http協定', function(f) {
                return `http://127.0.0.1:${f.port}/`
            }],
            ['埠為0', function() {
                return 'ws://127.0.0.1:0/'
            }],
        ]
        //首次建構即遇者: 設定錯誤不會自癒(url於建構時讀一次), 建構所回傳之Promise以固定訊息reject(不回顯網址、無code)並停止重連(不起計時器、不呼叫reconn回呼、不呼叫其餘回呼); 連線被拒、握手被拒等走error與close事件者不受影響(上列〈C3〉兩案)
        unusableUrls.forEach(function([name, mk]) {
            it(`網址${name}: 建構所回傳之Promise以固定訊息reject, 不連線(夾具未收到握手), 不起重連計時器, 不呼叫任何回呼`, async function() {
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
            let mirror = null
            let Mirror = null

            before(async function() {
                mirror = await makeMirror('c3-later-error')
                Mirror = mirror.Client
            })

            after(function() {
                mirror.remove()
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
            it(`funcs為${name}(非陣列): 不綁定, 不落定; 重連後取得合法之funcs才綁定`, async function() {
                let sent = 0
                let f = await serve({}, function(wsc, msg) {
                    sent++
                    reply(wsc, msg, { output: { sys: 'sys', funcs: sent === 1 ? v : ['ok'] } })
                })
                let pm = new Client({ url: f.url, token: 'u' })
                await waitUntil(function() {
                    return sent >= 1
                }, 'getFuncs answered')
                assert.strictEqual(await stillPending(pm, 300), true, 'the funcs list is not an array, so nothing is bound')
                f.terminateAll()
                let st = await settle(pm, 5000)
                assert.strictEqual(st.state, 'resolved')
                assert.deepStrictEqual(Object.keys(st.value), ['ok'])
            })
        })

        it('只採本連線取名單之回覆: 伺服器端先送來而形狀似名單之訊息(不帶識別碼、識別碼不符)不使建構落定, 其後之名單照常綁定; opt.error 0次', async function() {
            let hold = null
            let f = await serve({}, function(wsc, msg) {
                for (let extra of [{}, { _id: 'x' }, { _id: null }, { _id: msg._id + '0' }]) {
                    wsc.send(JSON.stringify({ ...extra, func: 'getFuncs', output: { sys: 'sys', funcs: ['fake'] } }))
                }
                hold = function() {
                    wsc.send(funcsReply(msg, ['real']))
                }
            })
            let errs = []
            let pm = new Client({
                url: f.url,
                token: 'u',
                error: function(err) {
                    errs.push(err)
                },
            })
            await waitUntil(function() {
                return hold !== null
            }, 'getFuncs asked')
            assert.strictEqual(await stillPending(pm, 100), true)
            hold()
            let st = await settle(pm, 3000)
            assert.strictEqual(st.state, 'resolved')
            assert.deepStrictEqual(Object.keys(st.value), ['real'])
            assert.deepStrictEqual(errs, [])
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

        it('funcs為空陣列: 綁定為空物件並落定', async function() {
            let f = await serve({}, [])
            let { wo } = await connect(f.url)
            assert.deepStrictEqual(Object.keys(wo), [])
        })

        it('名單含互相衝突之名稱(user.name、user.group、user、ok): 上層與其下層皆可呼叫, 函數本身已有之屬性(name)不被覆蓋, opt.error 0次; 首次與重連後皆同', async function() {
            let table = {}
            for (let name of ['user.name', 'user.group', 'user', 'ok']) {
                table[name] = function(wsc, msg) {
                    reply(wsc, msg, { output: msg.func })
                }
            }
            let f = await serve(table)
            let { wo, rec } = await connect(f.url)
            for (let round of ['first', 'reconnected']) {
                assert.strictEqual(await wo.user(null), 'user', round)
                assert.strictEqual(await wo.user.group(null), 'user.group', round)
                assert.strictEqual(typeof wo.user.name, 'string', round)
                assert.strictEqual(await wo.ok(null), 'ok', round)
                if (round === 'first') {
                    f.terminateAll()
                    await waitUntil(function() {
                        return f.callsOf('getFuncs').length >= 2 && rec.open.length >= 2
                    }, 'getFuncs again', 8000)
                    await wo.ok(null) //同一連線依序回覆: 此呼叫完成時, 重連後之名單已收到並綁定
                }
            }
            assert.deepStrictEqual(rec.error, [])
        })

        //permute, 全部排列
        function permute(list) {
            if (list.length <= 1) {
                return [list]
            }
            return list.flatMap((v, i) => permute([...list.slice(0, i), ...list.slice(i + 1)]).map((r) => [v, ...r]))
        }

        //以替身下層逐一給定名單, 不占用埠(名單經JSON往返, 同實際傳輸)
        describe('名單之名稱以路徑解讀, 結果與次序無關', function() {
            let mirror = null

            before(async function() {
                mirror = await makeMirror('c4-names')
            })

            after(function() {
                mirror.remove()
            })

            //名單, 與每個名稱所在處被呼叫時實際執行之伺服端函數(null為該處沒有本套件所綁之函數)
            let nameRows = [
                ['上層名稱與其各下層', ['user', 'user.group', 'user.group.list', 'ok'], ['user', 'user.group', 'user.group.list', 'ok']],
                ['函數本身已有之屬性與其下層', ['user', 'user.name', 'user.name.x', 'user.group'], ['user', null, null, 'user.group']],
                ['下層為數字與文字', ['v.0', 'v.b', 'v.10'], ['v.0', 'v.b', 'v.10']],
                ['下層為數字與length', ['a.0', 'a.length', 'ok'], ['a.0', 'a.length', 'ok']],
                ['下層為數字之兩種寫法', ['a.2', 'a[0]', 'ok'], ['a.2', 'a[0]', 'ok']],
                ['同一處之多種寫法: 取最短者', ['a.b', 'a["b"]', 'a[\'b\']', 'ok'], ['a.b', 'a.b', 'a.b', 'ok']],
                ['同一處之多種寫法: 短者之字序在後, 與同長者', ['["b"]', 'b', 'a["b"]', 'a[\'b\']'], ['b', 'b', 'a["b"]', 'a["b"]']],
                ['上層名稱以括號書寫而長於其下層', ['["user"]', 'user.x', 'user.group'], ['["user"]', 'user.x', 'user.group']],
                ['函數或物件只由繼承而來之名稱', ['user', 'user.call', 'toString', 'ok'], ['user', 'user.call', 'toString', 'ok']],
                ['函數繼承而來且不可指派之名稱', ['user', 'user.caller', 'user.arguments', 'ok'], ['user', 'user.caller', 'user.arguments', 'ok']],
                ['任一段為constructor、prototype、__proto__者不提供', ['constructor', 'a.__proto__', 'user', 'user.prototype'], [null, null, 'user', null]],
                ['then不提供, then.x與a.then照常', ['then', 'then.x', 'a.then', 'ok'], [null, 'then.x', 'a.then', 'ok']],
                ['then之其他寫法亦不提供', ['["then"]', '[then]', 'then.x', 'ok'], [null, null, 'then.x', 'ok']],
                ['只有then', ['then'], [null]],
                ['toJSON之各種寫法皆不提供, toJSON.x與a.toJSON照常', ['toJSON', '["toJSON"]', 'toJSON.x', 'a.toJSON'], [null, null, 'toJSON.x', 'a.toJSON']],
                ['只有toJSON', ['toJSON'], [null]],
                ['一段之內含點號者, 與同形之兩段名稱為不同處', ['x.y', '["x.y"].z', 'ok'], ['x.y', '["x.y"].z', 'ok']],
            ]
            for (let [title, names, runs] of nameRows) {
                it(`同一名單之任意排列, 綁定結果相同(${title}): 略過者不影響其餘, opt.error 0次, 未呼叫者不執行`, async function() {
                    let shapes = new Set()
                    for (let list of permute(names)) {
                        let hint = JSON.stringify(list)
                        await bindNames(mirror.Client, list, async function({ wo, called, errs }) {
                            await yieldLoop()
                            assert.deepStrictEqual(called, [], hint)
                            assert.deepStrictEqual(await runNames(wo, names), runs, hint)
                            assert.deepStrictEqual(errs, [], hint)
                            shapes.add(inspect(wo, { depth: null }))
                        })
                    }
                    assert.strictEqual(shapes.size, 1, [...shapes].join('\n')) //整個操作物件之形狀亦相同
                })
            }

            it('對操作物件執行JSON.stringify不送出呼叫, 伺服端有名為toJSON之函數者亦同', async function() {
                await bindNames(mirror.Client, ['toJSON', 'a.b', 'ok'], async function({ wo, called }) {
                    assert.strictEqual(JSON.stringify(wo), '{"a":{}}')
                    assert.strictEqual(await wo.ok(null), 'ok')
                    assert.deepStrictEqual(called, ['ok'])
                })
            })

            it('各層皆為一般物件(下層為數字者亦同)', async function() {
                await bindNames(mirror.Client, ['a.0', 'b.c.1'], async function({ wo }) {
                    assert.deepStrictEqual([wo, wo.a, wo.b, wo.b.c].map((v) => Object.getPrototypeOf(v) === Object.prototype), [true, true, true, true])
                })
            })

            it('操作物件只有名單所列之各處, 函數之上不多出其他屬性', async function() {
                let pathsOf = (o) => Object.keys(o).flatMap((k) => [k, ...pathsOf(o[k]).map((v) => `${k}.${v}`)])
                await bindNames(mirror.Client, ['user', 'user.group', 'a.0', 'ok'], async function({ wo }) {
                    assert.deepStrictEqual(pathsOf(wo).sort(), ['a', 'a.0', 'ok', 'user', 'user.group'])
                })
            })

            it('各處皆為一般屬性: 使用者可改寫(如包裝函數)與刪除, 不拋錯', async function() {
                await bindNames(mirror.Client, ['user', 'user.group', 'a.0'], async function({ wo }) {
                    let mine = function() {}
                    for (let [o, key] of [[wo.user, 'group'], [wo.a, '0'], [wo, 'user'], [wo, 'a']]) {
                        o[key] = mine
                        assert.strictEqual(o[key], mine, key)
                        delete o[key]
                        assert.strictEqual(Object.hasOwn(o, key), false, key)
                    }
                })
            })

            it('名單內不是非空字串之元素、過長而無法解讀為路徑之名稱: 略過, 其餘照綁, opt.error 0次', async function() {

                //long, 使toPath拋錯之名稱, 所需長度取決於執行環境, 故以實測取得
                let n = 1024
                while (!isError(attempt(toPath, `["${'a'.repeat(n)}`))) {
                    n *= 2
                }

                for (let names of [[1, null, '', true, {}, ['x'], ['ok2'], 'ok'], [`["${'a'.repeat(n)}`, 'ok']]) {
                    await bindNames(mirror.Client, names, async function({ wo, errs }) {
                        assert.deepStrictEqual(Object.keys(wo), ['ok'])
                        assert.strictEqual(await wo.ok(null), 'ok')
                        assert.deepStrictEqual(errs, [])
                    })
                }
            })
        })

        it('名稱含不可用之一段者整個略過, 不留下空的上層; 函數本身屬性之下層略過者亦同: 以三段以內之全部組合驗證', async function() {
            let segs = ['a', 'name', 'length', 'call', 'then', 'constructor', 'prototype', '__proto__']
            let bad = segs.slice(5)
            let paths = segs.flatMap((a) => [[a], ...segs.flatMap((b) => [[a, b], ...segs.map((c) => [a, b, c])])])

            //各組合各置於不同之起首名稱之下, 互不相干: s者只有該名稱, r者起首名稱本身亦為函數
            let names = paths.flatMap((p, i) => [`s${i}.${p.join('.')}`, `r${i}`, `r${i}.${p.join('.')}`])
            let mirror = await makeMirror('c4-names')
            try {
                await bindNames(mirror.Client, names, async function({ wo, errs }) {
                    assert.deepStrictEqual(errs, [])

                    //leaves, 操作物件內全部函數所在之處; 遇空物件即列出
                    let empties = []
                    let leaves = (o, at) => Object.keys(o).flatMap(function(k) {
                        let v = o[k]
                        let here = [...at, k]
                        let subs = leaves(v, here)
                        if (typeof v === 'function') {
                            return [here.join('.'), ...subs]
                        }
                        if (subs.length === 0) {
                            empties.push(here.join('.'))
                        }
                        return subs
                    })
                    let got = leaves(wo, []).sort()
                    assert.deepStrictEqual(empties, [])
                    let want = paths.flatMap(function(p, i) {
                        let ok = !p.some((k) => bad.includes(k))
                        let own = ['name', 'length'].includes(p[0]) //起首名稱為函數者, 此二者為其自有之屬性
                        return [`r${i}`, ...(ok ? [`s${i}.${p.join('.')}`] : []), ...(ok && !own ? [`r${i}.${p.join('.')}`] : [])]
                    }).sort()
                    assert.deepStrictEqual(got, want)
                    assert.deepStrictEqual([paths.length, want.length], [584, 584 + 155 + 93])
                })
            }
            finally {
                mirror.remove()
            }
        })

        it('名單內之字串包裝物件略過, 不綁定亦不影響其餘', async function() {

            //名單經JSON傳輸, 只有字串, 故於解析時把一個名稱換成包裝物件
            let orig = JSON.parse
            let n = 0
            let f = await serve({}, ['ok', '@boxed'])
            JSON.parse = function(text) {
                return orig(text, function(k, v) {
                    if (v !== '@boxed') {
                        return v
                    }
                    n++
                    return new String('boxed') // eslint-disable-line no-new-wrappers
                })
            }
            try {
                let { wo, rec } = await connect(f.url)
                assert.strictEqual(n > 0, true)
                assert.deepStrictEqual(Object.keys(wo), ['ok'])
                assert.deepStrictEqual(rec.error, [])
            }
            finally {
                JSON.parse = orig
            }
        })

        it('綁定名單前後, 內建物件之自有鍵皆不變(中間段為函數或物件所繼承之成員者, 上層先與下層先各一次)', async function() {
            let rows = [
                [['user', 'user.call.x'], ['user', 'user.call.x']],
                [['user', 'user.call', 'user.call.bind.x'], ['user', 'user.call', 'user.call.bind.x']],
                [['user', 'user.caller.x'], ['user', 'user.caller.x']],
                [['toString', 'toString.call'], ['toString', 'toString.call']],
                [['ok', 'valueOf.a.b'], ['ok', 'valueOf.a.b']],
                [['a.0', 'a.push.x'], ['a.0', 'a.push.x']],
                [['user', 'user.prototype.x', 'user.constructor.x', '__proto__.x', 'a.__proto__.x', 'constructor.prototype.x'], ['user', null, null, null, null, null]],
            ]
            let all = rows.flatMap(([names, runs]) => [{ names, runs }, { names: names.slice().reverse(), runs: runs.slice().reverse() }])
            let r = await bindInChild(all.map((v) => v.names))

            //比對本身看得到各種改動且可還原
            assert.deepStrictEqual(r.probe.seen.slice().sort(), ['Array.prototype.push.k1 added', 'Function.prototype.bind changed', 'Object.prototype.toString.Symbol(k2) added'])
            assert.deepStrictEqual(r.probe.left, [])

            assert.deepStrictEqual(r.rows, all.map((v) => ({ ...v, changed: [] })))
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
            assert.strictEqual(rec.length, 1, '每條連線恰通知一次')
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

        //沒有IPv6迴路者以固定理由略過(理由列於案名)
        let ipv6 = Object.values(os.networkInterfaces()).flat().some((v) => v.address === '::1')
        let itIpv6 = ipv6 ? it : it.skip
        itIpv6(`主機為IPv6之網址(ws://[::1]:埠): 連上只綁::1之伺服器, 可呼叫, authenticate收到之token為原值${ipv6 ? '' : '[略過: 本機沒有IPv6迴路(::1)]'}`, async function() {
            let srv = await boot({ opt: { port: 0, host: '::1' } }, { real: true })
            assert.strictEqual(srv.of('listening')[0].address, '::1')
            let { wo, rec } = await connect(`ws://[::1]:${srv.port}`, { token: 'usr' })
            assert.strictEqual(await wo.adm(null), 'ADMIN-RAN')
            await srv.sync()
            assert.deepStrictEqual([...new Set(srv.of('auth').map((e) => e.token))], ['usr'])
            assert.deepStrictEqual(rec.error, [])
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
        let suffixes = ['', '/api', '/api?x=1', '/api?x=1&token=old&y=2', '?token=old', '//api?x=1', '//', '/api#']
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
            for (let t of ['syncthrow', 'rej', 'rejnull', 'bad', 'nonpm-undef']) {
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
