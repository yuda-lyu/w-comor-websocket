//api層: 新舊版互通(只含合法呼叫, 不含舊版會當掉或懸置之輸入): 預設為本套件之使用者端與伺服器; 以環境變數CW_CLIENT_SRC與CW_SERVER_SRC可分別指到他版本之src夾(例: 已發布之舊版), 驗舊使用者端對新伺服器、新使用者端對舊伺服器之合法呼叫結果與本版對本版相同
//合法呼叫之集合: 輸出為真值(舊使用者端對output為0、false、空字串、null者永不落定, 屬已修正之缺陷, 不在互通範圍)、函數不拋錯、token為單純字元(舊使用者端不編碼token)
//舊版使用者端不讀opt.url與opt.token(固定連ws://localhost:8080、token固定'*'): 給CW_CLIENT_SRC時, 伺服器改綁8080(僅本機回送位址), 依token之案(token不同、驗證失敗)不適用而略過
import assert from 'assert'
import { loadClient, startChild, killAll, wait, waitUntil, watchUnhandled, trackReconn, settle } from './tools/comorWsTools.mjs'


let Client = null
let guard = null
let uw = null
let leaks = []
let FIXED = Boolean(process.env.CW_CLIENT_SRC)


//boot, 起子行程伺服器(函數只含合法呼叫者)並等其監聽
async function boot(cfg = {}, ovr = {}) {
    if (FIXED && ovr.port === undefined) {
        ovr = Object.assign({}, ovr, { port: 8080 })
    }
    let srv = await startChild(Object.assign({ plain: true }, cfg), ovr)
    await srv.ready()
    return srv
}


//connect, 建立使用者端並等其取得函數
async function connect(srv, token = 'usr', extra = {}) {
    let rec = { open: [], close: [], error: [], reconn: [] }
    let opt = Object.assign({
        url: `ws://127.0.0.1:${srv.port}`,
        token,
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
    let st = await settle(new Client(opt), 8000)
    assert.strictEqual(st.state, 'resolved')
    return { wo: st.value, rec }
}


describe('api-compat', function() {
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
        await killAll()
        let n = await uw.stop()
        if (n > 0) {
            leaks.push(this.currentTest.title)
        }
    })


    it('取得之函數: 名稱含點號者為巢狀物件', async function() {
        let srv = await boot()
        let { wo } = await connect(srv)
        assert.deepStrictEqual(Object.keys(wo).sort(), ['echo', 'grp', 'pub', 'slow'])
        assert.strictEqual(typeof wo.grp.add, 'function')
    })

    it('一般呼叫: 回傳函數結果', async function() {
        let srv = await boot()
        let { wo } = await connect(srv)
        assert.strictEqual(await wo.pub(null), 'pub')
        assert.strictEqual(await wo.grp.add({ a: 2, b: 5 }), 7)
    })

    let echoes = [
        ['物件', { a: 1, b: [1, 2, { c: 'd' }], e: null }],
        ['字串', 'text 中文 😀'],
        ['陣列', [1, 'two', [3]]],
        ['非零數字', 42],
        ['負數', -3.5],
        ['true', true],
    ]
    echoes.forEach(function([name, v]) {
        it(`輸入為${name}: 原樣往返`, async function() {
            let srv = await boot()
            let { wo } = await connect(srv)
            assert.deepStrictEqual(await wo.echo(v), v)
        })
    })

    it('並行多筆呼叫(回覆亂序): 各自得到自己之結果', async function() {
        let srv = await boot()
        let { wo } = await connect(srv)
        let ps = []
        for (let i = 1; i <= 8; i++) {
            ps.push(wo.slow({ ms: (9 - i) * 20, v: i }))
        }
        assert.deepStrictEqual(await Promise.all(ps), [1, 2, 3, 4, 5, 6, 7, 8])
    })

    it('連續多次呼叫', async function() {
        let srv = await boot()
        let { wo } = await connect(srv)
        for (let i = 1; i <= 20; i++) {
            assert.strictEqual(await wo.grp.add({ a: i, b: i }), 2 * i)
        }
    })

    it('一般token: 伺服器於握手與每則訊息之authenticate皆收到同一值', async function() {
        if (FIXED) {
            this.skip()
        }
        let srv = await boot()
        let { wo } = await connect(srv, 'usr')
        assert.strictEqual(await wo.pub(null), 'pub')
        await waitUntil(function() {
            return srv.count(function(e) {
                return e.ev === 'auth'
            }) >= 3
        }, 'handshake, getFuncs and call each authenticated')
        for (let e of srv.events.filter(function(x) {
            return x.ev === 'auth'
        })) {
            assert.strictEqual(e.token, 'usr')
        }
    })

    it('filterFuncs依token篩選: guest只得pub', async function() {
        if (FIXED) {
            this.skip()
        }
        let srv = await boot()
        let { wo } = await connect(srv, 'guest')
        assert.deepStrictEqual(Object.keys(wo), ['pub'])
        assert.strictEqual(await wo.pub(null), 'pub')
    })

    it('驗證失敗之token: 握手被拒(401), 使用者端通知error, 不取得函數', async function() {
        if (FIXED) {
            this.skip()
        }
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
        assert.ok(/401/.test(rec[0].message))
        let done = false
        pm.then(function() {
            done = true
        })
        await wait(200)
        assert.strictEqual(done, false)
    })

    it('伺服器中斷後於同一埠重啟: 使用者端自動重連, 原wo可繼續呼叫', async function() {
        let srv = await boot()
        let { wo, rec } = await connect(srv)
        assert.strictEqual(await wo.pub(null), 'pub')
        srv.child.kill()
        await srv.exited
        await waitUntil(function() {
            return rec.close.length >= 1
        }, 'close callback', 8000)
        await boot({}, { port: srv.port })
        await waitUntil(function() {
            return rec.open.length >= 2
        }, 'reconnected', 12000)
        assert.strictEqual(await wo.grp.add({ a: 1, b: 2 }), 3)
    })
})
