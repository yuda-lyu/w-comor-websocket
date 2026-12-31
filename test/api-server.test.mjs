//api層: 本套件伺服器(於子行程啟動, 只綁127.0.0.1)對遠端輸入之處置; 遠端輸入若使行程結束, 子行程之離開碼與其後另一條連線之呼叫即為證據
//案名前綴對應規則帳本(sgud/rule/rulebook_server.md): 〈W1〉遠端輸入不使行程結束 〈W2〉函數結果與失敗之回覆 〈W3〉驗證 〈W4〉函數清單依token 〈W5〉固定詞彙 〈W6〉連線設定 〈W7〉port 〈W8〉opt讀取 〈W9〉接收上限 〈WR〉執行期失敗之回報 〈REG〉合法呼叫不變
import assert from 'assert'
import zlib from 'zlib'
import { startChild, openWs, tryOpenWs, openNet, frame, occupy, killAll, isGone, wait, waitUntil } from './tools/comorWsTools.mjs'


//ALL, 全部函數名稱(含點號, 不含非函數與繼承者)
let ALL = ['pub', 'adm', 'echo', 'grp.add', 'slow', 'boom', 'boomSync', 'boomCode', 'boomCodeNum', 'boomStr', 'boomObj', 'boomNull', 'boomUndef', 'boomNum', 'boomEmptyMsg', 'boomHostileStr', 'boomGetter', 'boomProxy', 'boomMsg', 'boomMsgStr', 'zero', 'no', 'empty', 'nul', 'undef', 'big', 'circ', 'hostileOut']


//TAG, 診斷標籤之前綴
let TAG = 'w-comor-websocket WComorWebsocketServer'


//NOTICE, 未設驗證時之固定提示
let NOTICE = `[${TAG}] no verification is set, anyone who can connect can use this service; set opt.authenticate to require it`


//flat, 主控台輸出之連續空白併為一個(console.warn之第2引數為物件, 過長者會折行)
function flat(t) {
    return t.replace(/\s+/g, ' ')
}


//boot, 起子行程伺服器並等其監聽
async function boot(cfg = {}, ovr = {}) {
    let srv = await startChild(cfg, ovr)
    await srv.ready()
    return srv
}


//healthy, 其後另一條連線仍可呼叫成功, 且行程仍在
async function healthy(srv) {
    let c = await openWs(srv.port, 'u')
    let r = await c.rpc('pub', null, 'u')
    c.close()
    assert.ok(srv.alive(), 'server process must still be running')
    assert.strictEqual(r.output, 'pub', 'a new connection can still call')
}


//finish, 要求結束並斷言離開碼為0(遠端輸入使行程結束時離開碼為1)、PID已消失
async function finish(srv) {
    let r = await srv.quit()
    assert.strictEqual(r.forced, undefined, 'quit by itself')
    assert.strictEqual(r.code, 0, `exit code (stderr: ${srv.err.slice(0, 200)})`)
    assert.ok(isGone(srv.pid), 'pid gone')
}


//isCall, 子行程回報之函數被執行事件(pub函數於其authenticate通過之後才執行)
function isCall(name) {
    return function(e) {
        return e.ev === 'call' && e.name === name
    }
}


//isAuthEvent, 子行程回報之authenticate被呼叫事件
function isAuthEvent(e) {
    return e.ev === 'auth'
}


//waitCount, 等子行程經stdout回報之某類事件累計至少n筆後才回傳; ws連線(握手之101、呼叫之回覆)與子行程之stdout為兩條通道, 無先後保證, ws端已見到open或回覆時事件行未必已被讀入, 故斷言事件前須先等其出現(不以固定延時、不重試; 事件經同一條stdout依序到達, 等到某筆即其前之事件皆已讀入)
async function waitCount(srv, pred, n, msg) {
    await waitUntil(function() {
        return srv.count(pred) >= n
    }, msg)
}


//authTokens, 等子行程回報之authenticate事件累計至少n筆後, 回傳至今全部authenticate事件之token(依序)
async function authTokens(srv, n) {
    await waitCount(srv, isAuthEvent, n, `${n} authenticate events`)
    return srv.events.filter(isAuthEvent).map(function(e) {
        return e.token
    })
}


//flushEvents, 取事件筆數之基準值前, 或斷言某事件「未出現」前, 先同步子行程之stdout: 經連線c送出一則getFuncs(token為本次獨有之標記, 使其authenticate事件可辨), 等該標記之事件出現(同一條stdout依序到達, 其前所有事件皆已讀入; 該連線上先前請求所引發之事件, 於其回覆之前即已輸出, 故必在標記事件之前)
let flushSeq = 0
async function flushEvents(srv, c) {
    flushSeq++
    let tk = `flush-${flushSeq}`
    await c.rpc('getFuncs', null, tk)
    await waitCount(srv, function(e) {
        return isAuthEvent(e) && e.token === tk
    }, 1, `flush marker ${tk}`)
}


//single, 起一個伺服器、執行案、斷言健康後結束
async function single(cfg, fn) {
    let srv = await boot(cfg)
    await fn(srv)
    await healthy(srv)
    await finish(srv)
}


describe('api-server', function() {
    this.timeout(60000)

    after(async function() {
        await killAll()
    })


    describe('〈W1〉遠端輸入不使伺服器行程結束', function() {

        let frames = [
            ['未遮罩之框', function() {
                return frame({ payload: '{}', masked: false })
            }],
            ['RSV2已設之框', function() {
                return frame({ payload: '{}', rsv: 2 })
            }],
            ['未定義之opcode', function() {
                return frame({ opcode: 3, payload: 'x' })
            }],
            ['無效之UTF-8文字框', function() {
                return frame({ opcode: 1, payload: Buffer.from([0xff, 0xfe, 0xfd]) })
            }],
            ['過長之控制框(ping超過125位元組)', function() {
                return frame({ opcode: 9, payload: Buffer.alloc(200) })
            }],
            ['被分段之控制框', function() {
                return frame({ opcode: 9, fin: false, payload: 'x' })
            }],
            ['無起始之延續框', function() {
                return frame({ opcode: 0, payload: 'x' })
            }],
        ]
        frames.forEach(function([name, mk]) {
            it(`${name}: 僅該連線被關閉, 離開碼0, 其後新連線可呼叫`, async function() {
                await single({}, async function(srv) {
                    let bad = await openNet(srv.port)
                    assert.strictEqual(bad.status, 101)
                    bad.send(mk())
                    await bad.waitClose()
                })
            })
        })

        it('不合規之框前已有另一條正常連線: 正常連線不受影響(其進行中之呼叫仍得回覆)', async function() {
            await single({}, async function(srv) {
                let good = await openWs(srv.port, 'u')
                good.send({ token: 'u', _id: 'slow-1', func: 'slow', input: { ms: 300, v: 'late' } })
                let bad = await openNet(srv.port)
                bad.send(frame({ payload: '{}', masked: false }))
                await bad.waitClose()
                let r = await good.waitMsg(function(m) {
                    return m._id === 'slow-1'
                })
                assert.strictEqual(r.output, 'late')
                assert.strictEqual(good.isClosed(), false)
                good.close()
            })
        })

        //非物件之JSON與無法解析者
        let junk = [
            ['null', 'null'],
            ['數字', '123'],
            ['字串', '"str"'],
            ['true', 'true'],
            ['false', 'false'],
            ['陣列', '[1,2]'],
            ['空陣列', '[]'],
            ['被引號包住之物件字串', '"{}"'],
            ['無法解析', '{bad'],
            ['空字串', ''],
            ['空白', ' '],
            ['NUL字元', '\u0000'],
        ]
        junk.forEach(function([name, text]) {
            it(`訊息為${name}: 不回覆, 不呼叫authenticate, 行程不結束, 其後合法呼叫可得回覆`, async function() {
                await single({}, async function(srv) {
                    let c = await openWs(srv.port, 'u')
                    c.send(text)
                    let r = await c.rpc('pub', null, 'u')
                    assert.strictEqual(r.output, 'pub')
                    assert.strictEqual(c.msgs.length, 1, 'only the valid call is answered')
                    //authenticate只被呼叫2次: 握手與該合法呼叫; 先等該合法呼叫之函數被執行事件(其前之authenticate事件皆已讀入, 垃圾訊息若呼叫了authenticate其事件亦在其前)再斷言總數
                    await waitCount(srv, isCall('pub'), 1, 'pub call event')
                    assert.strictEqual(srv.count(isAuthEvent), 2)
                    c.close()
                })
            })
        })

        //_id含極深之巢狀陣列: JSON.parse可解析(解析不遞迴), JSON.stringify卻拋RangeError, 備援回覆再序列化同一_id亦拋錯; 訊息僅約200KB, 遠低於接收上限
        //V8 14(Node 26)起純巢狀陣列之序列化不再因深度拋錯, 故_id另帶一個非函數之toJSON鍵, 使其走遞迴序列化路徑(任一版本皆拋RangeError); 前提於案內斷言
        let deepIds = [
            ['一般函數', 'pub', 'u'],
            ['失敗之函數', 'boom', 'u'],
            ['找不到之函數', 'nonexistent', 'u'],
            ['getFuncs', 'getFuncs', 'u'],
            ['驗證失敗之token', 'pub', 'bad'],
        ]
        deepIds.forEach(function([name, func, token]) {
            it(`_id含極深之巢狀陣列(${name}): 不使行程結束, 其後合法呼叫可得回覆`, async function() {
                await single({}, async function(srv) {
                    let depth = 100000
                    let c = await openWs(srv.port, 'u')
                    let idText = `{"toJSON":0,"d":${'['.repeat(depth)}${']'.repeat(depth)}}`
                    assert.throws(() => JSON.stringify(JSON.parse(idText)), RangeError, '前提: 本引擎無法再序列化此_id')
                    c.send(`{"token":"${token}","func":"${func}","_id":${idText}}`)
                    let r = await c.rpc('pub', null, 'u')
                    assert.strictEqual(r.output, 'pub')
                    assert.ok(srv.alive(), 'server process must still be running')

                    //回覆: 請求之_id無法再序列化, 該則回覆改為不帶_id之固定錯誤(且恰一則)
                    let fb = c.msgs.filter(function(m) {
                        return m === undefined || m._id === undefined
                    })
                    assert.deepStrictEqual(fb, [{ output: { err: 'can not serialize output' }, reject: true }])
                    c.close()
                })
            })
        })

        it('二進位框內之合法JSON物件: 照常處理', async function() {
            await single({}, async function(srv) {
                let c = await openWs(srv.port, 'u')
                c.ws.send(Buffer.from(JSON.stringify({ token: 'u', _id: 'b1', func: 'pub' })), { binary: true })
                let r = await c.waitMsg(function(m) {
                    return m._id === 'b1'
                })
                assert.strictEqual(r.output, 'pub')
                c.close()
            })
        })

        it('函數之結果與失敗(含同步拋錯、reject、無法序列化)全數處理後行程仍在, 離開碼0', async function() {
            await single({}, async function(srv) {
                let c = await openWs(srv.port, 'u')
                for (let f of ['boom', 'boomSync', 'boomStr', 'boomNull', 'boomUndef', 'boomHostileStr', 'boomGetter', 'boomProxy', 'big', 'circ', 'hostileOut']) {
                    let r = await c.rpc(f, null, 'u')
                    assert.strictEqual(r.reject, true, f)
                }
                c.close()
            })
        })

        it('authenticate同步拋錯、reject、回傳非Promise: 握手與每則訊息皆不使行程結束', async function() {
            await single({}, async function(srv) {
                for (let t of ['syncthrow', 'rej', 'rejnull', 'bad', 'nonpm-undef', 'nonpm-false']) {
                    let r = await tryOpenWs(srv.port, t)
                    assert.strictEqual(r.ok, false, `handshake ${t}`)
                    let c = await openWs(srv.port, 'u')
                    let m = await c.rpc('pub', null, t)
                    assert.deepStrictEqual(m.output, { err: 'can not authenticate token' }, t)
                    assert.strictEqual(m.reject, true, t)
                    c.close()
                }
            })
        })

        it('送出後立即關閉之連線: 進行中之呼叫完成後不使行程結束', async function() {
            await single({}, async function(srv) {
                let c = await openWs(srv.port, 'u')
                c.send({ token: 'u', _id: 'gone-1', func: 'slow', input: { ms: 200, v: 1 } })
                c.close()
                await c.waitClosed()
                await wait(400)
            })
        })

        it('握手網址之格式異常: 不使行程結束', async function() {
            await single({}, async function(srv) {
                for (let q of ['', '?', '?token', '?token=', '?&&&', '?token=%E4%B8', '?token=%zz', '?token=a&token=b']) {
                    let c = await openWs(srv.port, 'u', { query: q })
                    c.close()
                }
            })
        })

    })


    describe('〈WR〉啟動失敗以reject回應, 執行期失敗(onClientChange)交診斷出口', function() {

        //assertPortInUse, 建構所回傳之Promise以原錯誤reject(帶code), 未監聽亦不印出Server running, 行程仍在
        async function assertPortInUse(srv) {
            let e = await srv.ctor()
            assert.strictEqual(e.ok, false)
            assert.strictEqual(e.pm, true, 'rejected, not thrown')
            assert.strictEqual(e.code, 'EADDRINUSE')
            await srv.sync()
            assert.strictEqual(srv.of('listening').length, 0)
            assert.strictEqual(srv.of('out').length, 0, 'nothing is printed')
            assert.ok(srv.alive())
        }

        it('埠被占用: 以原錯誤reject(code為EADDRINUSE), 不使行程結束, 不印出Server running, 不另交funLog', async function() {
            let occ = await occupy()
            let srv = await startChild({}, { port: occ.port })
            try {
                await assertPortInUse(srv)
                assert.strictEqual(srv.of('funLog').length, 0)
                await finish(srv)
            }
            finally {
                await occ.close()
            }
        })

        it('埠可用: 開始監聽後輸出Server running at(主機為localhost, 埠為實際監聽者)', async function() {
            await single({ opt: { port: 9123 } }, async function(srv) {
                let e = await srv.waitEvent(function(x) {
                    return x.ev === 'out' && x.line.includes('Server running')
                }, 'running line')
                assert.strictEqual(e.line, `Server running at: ws://localhost:${srv.port}`)
                assert.strictEqual(srv.of('listen')[0].port, 9123)
            })
        })

        it('埠被占用且未給funLog: 同以reject回應, 不輸出至主控台', async function() {
            let occ = await occupy()
            let srv = await startChild({ funLog: false }, { port: occ.port })
            try {
                await assertPortInUse(srv)
                assert.strictEqual(srv.err, '')
                await finish(srv)
            }
            finally {
                await occ.close()
            }
        })

        ;['throw', 'reject'].forEach(function(mode) {
            it(`埠被占用、未給authenticate且funLog自身${mode === 'throw' ? '拋錯' : '回傳rejection'}: 提示恰一次, 仍以EADDRINUSE reject, 不使行程結束`, async function() {
                let occ = await occupy()
                let srv = await startChild({ funLog: mode, auth: false }, { port: occ.port })
                try {
                    await assertPortInUse(srv)
                    assert.deepStrictEqual(srv.of('funLog').map((e) => [e.msg, e.info.reason]), [[NOTICE, 'noAuthenticate']])
                    await finish(srv)
                }
                finally {
                    await occ.close()
                }
            })
        })

        ;['throw', 'reject'].forEach(function(mode) {
            it(`onClientChange${mode === 'throw' ? '拋錯' : '回傳被拒絕之Promise'}: 不影響連線與請求, 以funLog(reason為onClientChange)回報(連線與斷線各一次)`, async function() {
                let srv = await boot({ onClientChange: mode })
                let c = await openWs(srv.port, 'u')
                let r = await c.rpc('pub', null, 'u')
                assert.strictEqual(r.output, 'pub', '連線後之訊息監聽已註冊')
                await srv.waitEvent(function(e) {
                    return e.ev === 'funLog'
                }, 'report on connect')
                c.close()
                await waitUntil(function() {
                    return srv.count(function(e) {
                        return e.ev === 'funLog'
                    }) === 2
                }, 'report on close')
                for (let e of srv.events.filter(function(x) {
                    return x.ev === 'funLog'
                })) {
                    assert.strictEqual(e.msg, `[${TAG}] onClientChange failed`)
                    assert.deepStrictEqual(e.info, { fn: TAG, reason: 'onClientChange', errType: 'Error' })
                    assert.strictEqual(e.detail, 'Error: SECRET-MARK-onClientChange ws://***@db.local/x', '第3引數為遮蔽憑證後之錯誤')
                }
                await healthy(srv)
                await finish(srv)
            })
        })

        it('onClientChange失敗且未給funLog: 改以console.warn輸出', async function() {
            let srv = await boot({ onClientChange: 'throw', funLog: false })
            let c = await openWs(srv.port, 'u')
            await c.rpc('pub', null, 'u')
            await waitUntil(function() {
                return flat(srv.err).includes(`[${TAG}] onClientChange failed { fn: '${TAG}', reason: 'onClientChange', errType: 'Error' }`)
            }, 'console.warn output')
            assert.strictEqual(srv.err.includes('SECRET-MARK'), false, '未開logDetail者不含錯誤訊息')
            c.close()
            await finish(srv)
        })

        it('onClientChange正常: 連線數依序為1、2、1、0, 且收到者為複本(其改寫不影響內部連線陣列)', async function() {
            let srv = await boot({ onClientChange: 'mutate' })
            let a = await openWs(srv.port, 'u')
            let b = await openWs(srv.port, 'u')
            a.close()
            await waitUntil(function() {
                return srv.count(function(e) {
                    return e.ev === 'clients'
                }) === 3
            }, 'third change')
            b.close()
            await waitUntil(function() {
                return srv.count(function(e) {
                    return e.ev === 'clients'
                }) === 4
            }, 'fourth change')
            assert.deepStrictEqual(srv.events.filter(function(e) {
                return e.ev === 'clients'
            }).map(function(e) {
                return e.n
            }), [1, 2, 1, 0])
            await finish(srv)
        })

        it('未給onClientChange或給了非函數: 略過, 不使行程結束', async function() {
            for (let v of [{ $ref: 'undefined' }, null, 5, 'abc', {}]) {
                let srv = await boot({ onClientChange: 'none', opt: { onClientChange: v } })
                let c = await openWs(srv.port, 'u')
                let r = await c.rpc('pub', null, 'u')
                assert.strictEqual(r.output, 'pub')
                c.close()
                assert.strictEqual(srv.count(function(e) {
                    return e.ev === 'clients'
                }), 0)
                await finish(srv)
            }
        })

    })


    describe('〈W2〉函數結果與失敗之回覆', function() {
        let srv = null
        let c = null

        before(async function() {
            srv = await boot({})
            c = await openWs(srv.port, 'u')
        })

        after(async function() {
            c.close()
            await healthy(srv)
            await finish(srv)
        })

        //函數reject或拋錯: output為{ err, name?, code? }且reject旗標為true, 不含stack
        let rejects = [
            ['boom', { err: 'func failed', name: 'Error' }],
            ['boomSync', { err: 'sync failed', name: 'Error' }],
            ['boomCode', { err: 'coded failure', name: 'CodedError', code: 'E_CODED' }],
            ['boomCodeNum', { err: 'num coded', name: 'Error', code: 42 }],
            ['boomStr', { err: 'plain string failure' }],
            ['boomObj', { err: '{"a":1}' }],
            ['boomNull', { err: 'null' }],
            ['boomUndef', { err: 'undefined' }],
            ['boomNum', { err: '7' }],
            ['boomEmptyMsg', { err: 'EmptyMsgError', name: 'EmptyMsgError' }],
            ['boomHostileStr', { err: 'unknown error' }],
        ]
        rejects.forEach(function([f, expected]) {
            it(`${f}: 以{ err }與reject旗標回覆`, async function() {
                let r = await c.rpc(f, null, 'u')
                assert.deepStrictEqual(r.output, expected)
                assert.strictEqual(r.reject, true)
                assert.strictEqual(JSON.stringify(r).includes('stack'), false)
            })
        })

        it('錯誤值之message存取器拋錯(boomGetter)與已撤銷之Proxy(boomProxy): 仍以reject旗標回覆字串訊息', async function() {
            for (let f of ['boomGetter', 'boomProxy']) {
                let r = await c.rpc(f, null, 'u')
                assert.strictEqual(r.reject, true, f)
                assert.strictEqual(typeof r.output.err, 'string', f)
                assert.ok(r.output.err !== '', f)
            }
        })

        it('錯誤訊息內之憑證(網址帳密、password=、token=後之值)被遮蔽, 其餘文字原樣', async function() {
            let r = await c.rpc('boomMsg', { msg: 'connect ws://admin:Sup3rSecret@db.local:5432/x failed password=hunter2xx token=abcd1234 done' }, 'u')
            assert.strictEqual(r.reject, true)
            assert.strictEqual(r.output.err.includes('Sup3rSecret'), false)
            assert.strictEqual(r.output.err.includes('hunter2xx'), false)
            assert.strictEqual(r.output.err.includes('abcd1234'), false)
            assert.ok(r.output.err.startsWith('connect ws://'))
            assert.ok(r.output.err.endsWith('done'))
            let r2 = await c.rpc('boomMsg', { msg: 'ordinary failure text' }, 'u')
            assert.strictEqual(r2.output.err, 'ordinary failure text')
        })

        it('帶憑證之字串型拒絕值亦被遮蔽', async function() {
            let r = await c.rpc('boomMsgStr', { msg: 'bad login for postgres://user1:Pa55w0rdX@h:5432/d' }, 'u')
            assert.strictEqual(r.reject, true)
            assert.strictEqual(r.output.err.includes('Pa55w0rdX'), false)
            assert.ok(r.output.err.startsWith('bad login for postgres://'))
        })

        //結果為0、false、''、null: 原樣回覆(回覆含output鍵)
        let falsy = [['zero', 0], ['no', false], ['empty', ''], ['nul', null]]
        falsy.forEach(function([f, expected]) {
            it(`${f}: output為${JSON.stringify(expected)}原樣回覆`, async function() {
                let r = await c.rpc(f, null, 'u')
                assert.ok(Object.prototype.hasOwnProperty.call(r, 'output'))
                assert.deepStrictEqual(r.output, expected)
                assert.strictEqual(r.reject, undefined)
            })
        })

        it('函數回傳undefined: 回覆帶_id且不含output(使用者端以undefined落定)', async function() {
            let r = await c.rpc('undef', null, 'u')
            assert.ok(typeof r._id === 'string')
            assert.strictEqual(Object.prototype.hasOwnProperty.call(r, 'output'), false)
            assert.strictEqual(r.reject, undefined)
        })

        ;['big', 'circ', 'hostileOut'].forEach(function(f) {
            it(`${f}: 回覆無法序列化時改回固定錯誤與reject旗標, 帶原_id`, async function() {
                let r = await c.rpc(f, null, 'u')
                assert.deepStrictEqual(r.output, { err: 'can not serialize output' })
                assert.strictEqual(r.reject, true)
                assert.deepStrictEqual(Object.keys(r).sort(), ['_id', 'output', 'reject'])
            })
        })

        it('請求自帶之reject旗標、output欄位不沿用: 成功之回覆不含reject, output為函數結果', async function() {
            c.send({ token: 'u', _id: 'forge-1', func: 'pub', reject: true, output: 'forged', extra: 1 })
            let r = await c.waitMsg(function(m) {
                return m._id === 'forge-1'
            })
            assert.strictEqual(r.reject, undefined)
            assert.strictEqual(r.output, 'pub')
        })

        it('驗證不通過與找不到函數之回覆: reject恰為true, 且只由本服務設定(請求自帶true或false者皆不沿用)', async function() {
            for (let own of [true, false]) {
                c.send({ token: 'denied', _id: `forge-2-${own}`, func: 'pub', reject: own })
                c.send({ token: 'u', _id: `forge-3-${own}`, func: 'nope', reject: own })
                for (let id of [`forge-2-${own}`, `forge-3-${own}`]) {
                    let r = await c.waitMsg(function(m) {
                        return m._id === id
                    })
                    assert.strictEqual(r.reject, true, id)
                }
            }
        })

        it('回覆只含_id與output, 不含請求之token、func與input', async function() {
            let r = await c.rpc('echo', { big: 'x'.repeat(100) }, 'u')
            assert.deepStrictEqual(Object.keys(r).sort(), ['_id', 'output'])
            assert.deepStrictEqual(r.output, { big: 'x'.repeat(100) })
        })

        it('input為null、未給、各種型別: 傳給函數原值, 不使行程結束', async function() {
            for (let v of [null, 0, '', false, [1, 2], { a: { b: 1 } }, 'str', 1.5]) {
                let r = await c.rpc('echo', v, 'u')
                if (v === null) {
                    assert.strictEqual(r.output, null)
                }
                else {
                    assert.deepStrictEqual(r.output, v)
                }
            }
            c.send({ token: 'u', _id: 'noinput', func: 'echo' })
            let r = await c.waitMsg(function(m) {
                return m._id === 'noinput'
            })
            assert.strictEqual(Object.prototype.hasOwnProperty.call(r, 'output'), false, '函數回傳undefined')
        })

        it('請求缺func: 回can not find function, 不得退為呼叫名稱為x之函數', async function() {
            await single({ extra: 'x' }, async function(srv) {
                let c = await openWs(srv.port, 'u')
                c.send({ token: 'u', _id: 'nofunc' })
                let r = await c.waitMsg(function(m) {
                    return m._id === 'nofunc'
                })
                assert.deepStrictEqual(r.output, { err: 'can not find function' })
                assert.strictEqual(r.reject, true)
                let r2 = await c.rpc('x', null, 'u')
                assert.strictEqual(r2.output, 'X-RAN', '夾具之x函數可被正常呼叫')
                c.close()
            })
        })

        it('回覆送出時連線已被中斷: 不使行程結束, 以funLog(reason為send)回報, 主控台無送出失敗之輸出', async function() {
            await single({ extra: 'drop' }, async function(srv) {
                let c = await openWs(srv.port, 'u')
                c.send({ token: 'u', _id: 'drop1', func: 'dropAndReply' })
                let e = await srv.waitEvent(function(x) {
                    return x.ev === 'funLog'
                }, 'send failure report')
                assert.strictEqual(e.msg, `[${TAG}] send output failed`)
                assert.strictEqual(e.info.reason, 'send')
                assert.deepStrictEqual(srv.of('out').map((x) => x.line), [`Server running at: ws://localhost:${srv.port}`])
                c.close()
            })
        })

    })


    //assertClean, 該回覆在連線上實際送出之原始文字不含函數原始碼、Symbol描述、憑證原文與stack
    function assertClean(c, r) {
        let raw = c.raws[c.msgs.indexOf(r)]
        assert.ok(typeof raw === 'string' && raw.includes(r._id), 'raw reply text')
        for (let bad of ['SECRET', 'Sup3rSecret', 'hunter2xx', 'return ', '=>', 'function', 'stack', 'comorWsChild', '\\n    at ']) {
            assert.strictEqual(raw.includes(bad), false, `wire text must not contain ${JSON.stringify(bad)}`)
        }
    }


    describe('〈W2〉函數丟出或拒絕之值經cvErr轉換', function() {
        let srv = null
        let c = null

        before(async function() {
            srv = await boot({ extra: 'conv' })
            c = await openWs(srv.port, 'u')
        })

        after(async function() {
            c.close()
            await healthy(srv)
            await finish(srv)
        })

        let rows = [
            ['boomFn', { err: '[Function]' }],
            ['boomArrow', { err: '[Function]' }],
            ['boomClass', { err: '[Function]' }],
            ['boomMsgFn', { err: '[Function]' }],
            ['boomCred', { err: 'connect mongodb://***@db.local/x', name: 'Error' }],
            ['boomCredJson', { err: '{"url":"mongodb://***@db.local/x"}' }],
            ['boomObjMsg', { err: 'm' }],
            ['boomCodeEmpty', { err: 'coded', name: 'Error' }],
            ['boomCodeNaN', { err: 'coded', name: 'Error' }],
            ['boomCodeInf', { err: 'coded', name: 'Error' }],
            ['boomCodeNegInf', { err: 'coded', name: 'Error' }],
            ['boomCodeZero', { err: 'coded', name: 'Error', code: 0 }],
            ['boomVm', { err: 'vm realm failure', name: 'RangeError' }],
            ['boomBool', { err: 'true' }],
            ['boomArr', { err: '[1,2]' }],
            ['boomEmptyStr', { err: 'unknown error' }],
            ['boomNaN', { err: 'NaN' }],
            ['boomCircThrow', { err: '{"a":1,"self":"[Circular]"}' }],
        ]
        rows.forEach(function([f, expected]) {
            it(`${f}: output恰為${JSON.stringify(expected)}, reject為true, 原始文字不含原始碼、憑證與stack`, async function() {
                let r = await c.rpc(f, null, 'u')
                assert.deepStrictEqual(r.output, expected)
                assert.strictEqual(r.reject, true)
                assert.deepStrictEqual(Object.keys(r).sort(), ['_id', 'output', 'reject'])
                assertClean(c, r)
            })
        })

    })


    describe('〈W2〉回傳值無法傳輸者回可辨識之拒絕, 其餘原樣', function() {
        let srv = null
        let c = null

        before(async function() {
            srv = await boot({ extra: 'conv' })
            c = await openWs(srv.port, 'u')
        })

        after(async function() {
            c.close()
            await healthy(srv)
            await finish(srv)
        })

        //回傳值經JSON序列化後會被省略者
        ;['fnOut', 'classOut', 'symOut', 'toJsonUndefOut', 'toJsonFnOut'].forEach(function(f) {
            it(`${f}: 回覆output為{ err: 'can not serialize output' }且reject為true, 不含原始碼與stack`, async function() {
                let r = await c.rpc(f, null, 'u')
                assert.deepStrictEqual(r.output, { err: 'can not serialize output' })
                assert.strictEqual(r.reject, true)
                assert.deepStrictEqual(Object.keys(r).sort(), ['_id', 'output', 'reject'])
                assertClean(c, r)
            })
        })

        //序列化拋錯者: 同一固定錯誤
        ;['bigNestedOut', 'toJsonGetterThrowOut'].forEach(function(f) {
            it(`${f}: 回覆output為{ err: 'can not serialize output' }且reject為true`, async function() {
                let r = await c.rpc(f, null, 'u')
                assert.deepStrictEqual(r.output, { err: 'can not serialize output' })
                assert.strictEqual(r.reject, true)
                assert.deepStrictEqual(Object.keys(r).sort(), ['_id', 'output', 'reject'])
                assertClean(c, r)
            })
        })

        let kept = [
            ['dateOut', '1970-01-01T00:00:00.000Z'],
            ['toJsonValOut', { k: 1 }],
            ['toJsonNullOut', null],
            ['fnMemberOut', { b: 1 }],
            ['getterCountOut', { n: 1 }], //一般物件(無toJSON)只序列化一次, 存取器只被讀一次
        ]
        kept.forEach(function([f, expected]) {
            it(`${f}: output為${JSON.stringify(expected)}原樣回覆, 不帶reject`, async function() {
                let r = await c.rpc(f, null, 'u')
                assert.deepStrictEqual(r.output, expected)
                assert.strictEqual(r.reject, undefined)
                assertClean(c, r)
            })
        })

    })


    describe('〈W3〉驗證: 等候後恰為true才通過(直接回傳與Promise相同), 其餘皆為驗證不通過', function() {
        let srv = null

        before(async function() {
            srv = await boot({})
        })

        after(async function() {
            await healthy(srv)
            await finish(srv)
        })

        let denied = ['syncthrow', 'rej', 'rejnull', 'bad', 'denied', 'zero', 'truthy', 'nonpm-false', 'nonpm-undef', 'nonpm-str']
        denied.forEach(function(t) {
            it(`token為${t}: 握手以401拒絕, 每則訊息回固定之驗證失敗訊息且不執行函數`, async function() {
                let h = await tryOpenWs(srv.port, t)
                assert.strictEqual(h.ok, false)
                assert.strictEqual(h.statusCode, 401)
                let c = await openWs(srv.port, 'u')
                await flushEvents(srv, c)
                let before = srv.count(function(e) {
                    return e.ev === 'call'
                })
                let r = await c.rpc('adm', null, t)
                assert.deepStrictEqual(r.output, { err: 'can not authenticate token' })
                assert.strictEqual(r.reject, true)
                await flushEvents(srv, c)
                assert.strictEqual(srv.count(function(e) {
                    return e.ev === 'call'
                }), before, 'adm not run')
                c.close()
            })
        })

        ;['nonpm-true', 'u', '*'].forEach(function(t) {
            it(`token為${t}(直接回傳或以Promise resolve為true): 握手通過, 呼叫成功`, async function() {
                let c = await openWs(srv.port, t)
                let r = await c.rpc('pub', null, t)
                assert.strictEqual(r.output, 'pub')
                c.close()
            })
        })

        it('未給authenticate: 全部通過, 啟動時提示恰一次', async function() {
            let s = await boot({ auth: false })
            let c = await openWs(s.port, 'whatever')
            assert.strictEqual((await c.rpc('pub', null, 'anything')).output, 'pub')
            c.close()
            await s.sync()
            assert.deepStrictEqual(s.of('funLog'), [{ ev: 'funLog', msg: NOTICE, info: { fn: TAG, reason: 'noAuthenticate' }, n: 2, detail: '__undefined__' }])
            await finish(s)
        })

        it('驗證失敗之連線不被加入連線清單(onClientChange未被呼叫)', async function() {
            let s = await boot({})
            let h = await tryOpenWs(s.port, 'rej')
            assert.strictEqual(h.ok, false)
            assert.strictEqual(s.count(function(e) {
                return e.ev === 'clients'
            }), 0)
            await finish(s)
        })

        //以reject拒絕啟動: authenticate與filterFuncs給了而非函數
        let invalid = [
            ['字串', 'abc'],
            ['物件', {}],
            ['true', true],
            ['數字', 5],
            ['false', false],
            ['0', 0],
            ['空字串', ''],
            ['陣列', []],
            ['類別實例', { $ref: 'instance' }],
        ]
        ;['authenticate', 'filterFuncs'].forEach(function(key) {
            invalid.forEach(function([name, v]) {
                it(`${key}給了${name}: 以固定訊息reject(不同步拋錯), 不建立伺服器`, async function() {
                    let s = await startChild({ opt: { [key]: v } })
                    let e = await s.waitEvent(function(x) {
                        return x.ev === 'ctor'
                    }, 'ctor')
                    assert.strictEqual(e.ok, false)
                    assert.strictEqual(e.pm, true)
                    assert.strictEqual(e.message, `invalid opt.${key}: must be a function`)
                    assert.strictEqual(s.count(function(x) {
                        return x.ev === 'listen'
                    }), 0, 'no server created')
                    await s.quit()
                })
            })

            ;[{ $ref: 'undefined' }, null].forEach(function(v) {
                it(`${key}給了${v === null ? 'null' : 'undefined'}: 視為未給`, async function() {
                    let s = await boot({ opt: { [key]: v } })
                    let c = await openWs(s.port, 'any')
                    let r = await c.rpc('adm', null, 'any')
                    assert.strictEqual(r.output, 'ADMIN-RAN')
                    c.close()
                    await finish(s)
                })
            })
        })

    })


    describe('〈W4〉函數清單依token計算並於呼叫時驗證', function() {
        let srv = null
        let c = null

        before(async function() {
            srv = await boot({})
            c = await openWs(srv.port, 'u')
        })

        after(async function() {
            c.close()
            await healthy(srv)
            await finish(srv)
        })

        function adminRuns() {
            return srv.count(function(e) {
                return e.ev === 'call' && e.name === 'adm'
            })
        }

        //adminRunsSettled, 先同步子行程之stdout再取筆數: 基準值不被前序案遲到之事件污染, 「未執行」之斷言亦不因事件遲到而假綠
        async function adminRunsSettled() {
            await flushEvents(srv, c)
            return adminRuns()
        }

        it('getFuncs: 只含opt.funcs自有且為函數之鍵(不含非函數值、物件、原型鏈名稱)', async function() {
            let r = await c.rpc('getFuncs', null, 'u')
            assert.deepStrictEqual(r.output, { sys: 'sys', funcs: ALL })
        })

        it('guest之清單被篩除, 且guest呼叫被篩除之函數得固定錯誤、函數未被執行', async function() {
            let r = await c.rpc('getFuncs', null, 'guest')
            assert.deepStrictEqual(r.output.funcs, ['pub'])
            let before = await adminRunsSettled()
            let r2 = await c.rpc('adm', null, 'guest')
            assert.deepStrictEqual(r2.output, { err: 'can not find function' })
            assert.strictEqual(r2.reject, true)
            assert.strictEqual(await adminRunsSettled(), before)
        })

        it('guest查過清單後, 一般token之清單與呼叫不受影響(共用名單不被改寫)', async function() {
            await c.rpc('getFuncs', null, 'guest')
            let r = await c.rpc('getFuncs', null, 'u')
            assert.deepStrictEqual(r.output.funcs, ALL)
            let before = await adminRunsSettled()
            let r2 = await c.rpc('adm', null, 'u')
            assert.strictEqual(r2.output, 'ADMIN-RAN')

            //函數被執行之事件經子行程之stdout回報, 與ws回覆分屬兩條通道, 先等其出現再斷言筆數
            await waitUntil(function() {
                return adminRuns() >= before + 1
            }, 'adm call event')
            assert.strictEqual(adminRuns(), before + 1)
        })

        it('同一連線上guest與一般token交錯: 各依自己之token計算', async function() {
            c.send({ token: 'guest', _id: 'i1', func: 'getFuncs' })
            c.send({ token: 'u', _id: 'i2', func: 'adm' })
            c.send({ token: 'guest', _id: 'i3', func: 'adm' })
            c.send({ token: 'u', _id: 'i4', func: 'getFuncs' })
            let [r1, r2, r3, r4] = await Promise.all(['i1', 'i2', 'i3', 'i4'].map(function(id) {
                return c.waitMsg(function(m) {
                    return m._id === id
                })
            }))
            assert.deepStrictEqual(r1.output.funcs, ['pub'])
            assert.strictEqual(r2.output, 'ADMIN-RAN')
            assert.deepStrictEqual(r3.output, { err: 'can not find function' })
            assert.strictEqual(r3.reject, true)
            assert.deepStrictEqual(r4.output.funcs, ALL)
        })

        it('filterFuncs收到全部名稱之複本: 其就地清空不影響其後任何token之清單', async function() {
            let r = await c.rpc('getFuncs', null, 'mutate')
            assert.deepStrictEqual(r.output.funcs, [])
            let r2 = await c.rpc('getFuncs', null, 'u')
            assert.deepStrictEqual(r2.output.funcs, ALL)

            //filterFuncs被呼叫之事件經子行程之stdout回報, 與ws回覆分屬兩條通道, 先等其出現再斷言內容
            let isMutateFilter = function(e) {
                return e.ev === 'filter' && e.token === 'mutate' && e.isArr === true && e.n === ALL.length
            }
            await waitCount(srv, isMutateFilter, 1, 'filter event of the mutate token')
            assert.ok(srv.events.some(isMutateFilter))
        })

        it('filterFuncs回傳之名稱與opt.funcs取交集(不存在者、原型鏈名稱、非字串元素皆剔除)', async function() {
            let r = await c.rpc('getFuncs', null, 'fextra')
            assert.deepStrictEqual(r.output.funcs, ALL)
            let r2 = await c.rpc('getFuncs', null, 'fnonstr')
            assert.deepStrictEqual(r2.output.funcs, ['pub'])
            let r3 = await c.rpc('getFuncs', null, 'fnone')
            assert.deepStrictEqual(r3.output.funcs, [])
        })

        ;['fnonarr', 'fnull'].forEach(function(t) {
            it(`filterFuncs回傳非陣列(${t}): 該次呼叫以固定訊息回覆, 不執行函數, 行程不結束`, async function() {
                for (let f of ['getFuncs', 'adm']) {
                    let before = await adminRunsSettled()
                    let r = await c.rpc(f, null, t)
                    assert.deepStrictEqual(r.output, { err: 'can not filter functions' })
                    assert.strictEqual(r.reject, true)
                    assert.strictEqual(await adminRunsSettled(), before)
                }
            })
        })

        it('filterFuncs reject: 該次呼叫以固定訊息回覆(reject旗標, 不含其錯誤文字), 其後之呼叫不受影響', async function() {
            let r = await c.rpc('pub', null, 'ffail')
            assert.deepStrictEqual(r.output, { err: 'can not filter functions' })
            assert.strictEqual(r.reject, true)
            assert.strictEqual(c.raws[c.msgs.indexOf(r)].includes('filter failed'), false)
            let r2 = await c.rpc('pub', null, 'u')
            assert.strictEqual(r2.output, 'pub')
        })

        //函數名稱須為opt.funcs自有之函數且為該token可用者
        let names = [
            '__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', '__defineGetter__',
            'inheritedFn', 'nonfn', 'nested', 'nope', '', ' pub', 'pub ', 'PUB', 'grp', 'grp.', 'grp.add.x', 'getFuncs ', 'GETFUNCS',
        ]
        names.forEach(function(f) {
            it(`函數名稱${JSON.stringify(f)}: 回固定之找不到函數訊息, 不回顯名稱`, async function() {
                let r = await c.rpc(f, null, 'u')
                assert.deepStrictEqual(r.output, { err: 'can not find function' })
                assert.strictEqual(r.reject, true)
            })
        })

        let nonStr = [['陣列(含可用函數名稱)', ['pub']], ['空陣列', []], ['物件', { a: 1 }], ['數字', 5], ['null', null], ['true', true], ['0', 0]]
        nonStr.forEach(function([name, v]) {
            it(`func為${name}: 不被當成函數名稱, 回固定之找不到函數訊息, 函數未被執行`, async function() {
                await flushEvents(srv, c)
                let before = srv.count(function(e) {
                    return e.ev === 'call'
                })
                let r = await c.rpc(v, null, 'u')
                assert.deepStrictEqual(r.output, { err: 'can not find function' })
                assert.strictEqual(r.reject, true)
                await flushEvents(srv, c)
                assert.strictEqual(srv.count(function(e) {
                    return e.ev === 'call'
                }), before)
            })
        })

        it('未給func之請求: 回固定之找不到函數訊息', async function() {
            c.send({ token: 'u', _id: 'nofunc' })
            let r = await c.waitMsg(function(m) {
                return m._id === 'nofunc'
            })
            assert.deepStrictEqual(r.output, { err: 'can not find function' })
            assert.strictEqual(r.reject, true)
        })

        it('名稱含點號之函數(grp.add)可呼叫', async function() {
            let r = await c.rpc('grp.add', { a: 2, b: 3 }, 'u')
            assert.strictEqual(r.output, 5)
        })

        it('進行中之呼叫與其他token之清單查詢並行: 結果各自正確', async function() {
            c.send({ token: 'u', _id: 'p1', func: 'slow', input: { ms: 150, v: 'A' } })
            c.send({ token: 'guest', _id: 'p2', func: 'getFuncs' })
            c.send({ token: 'u', _id: 'p3', func: 'slow', input: { ms: 20, v: 'B' } })
            let rs = await Promise.all(['p1', 'p2', 'p3'].map(function(id) {
                return c.waitMsg(function(m) {
                    return m._id === id
                })
            }))
            assert.strictEqual(rs[0].output, 'A')
            assert.deepStrictEqual(rs[1].output.funcs, ['pub'])
            assert.strictEqual(rs[2].output, 'B')
        })

    })


    describe('〈W5〉錯誤訊息為固定詞彙, 不回顯token與輸入', function() {
        let srv = null
        let c = null

        before(async function() {
            srv = await boot({})
            c = await openWs(srv.port, 'u')
        })

        after(async function() {
            c.close()
            await healthy(srv)
            await finish(srv)
        })

        it('找不到函數: output恰為{ err: "can not find function" }, 不含函數名稱與input', async function() {
            let r = await c.rpc('Marker-Func-9137', { secret: 'Marker-Input-4471' }, 'u')
            assert.deepStrictEqual(r.output, { err: 'can not find function' })
            assert.strictEqual(r.reject, true)
        })

        it('驗證失敗: output恰為{ err: "can not authenticate token" }, 不含token', async function() {
            let r = await c.rpc('pub', { secret: 'Marker-Input-4471' }, 'denied')
            assert.deepStrictEqual(r.output, { err: 'can not authenticate token' })
            assert.strictEqual(r.reject, true)
        })

        it('驗證失敗之token含特殊字元: 同一固定訊息', async function() {
            for (let t of ['deny:a b', 'deny:中文token', 'deny:<script>', `deny:${'x'.repeat(2000)}`]) {
                let r = await c.rpc('pub', null, t)
                assert.deepStrictEqual(r.output, { err: 'can not authenticate token' })
                assert.strictEqual(r.reject, true)
            }
        })

        it('驗證失敗之連線握手: 回應內文不含token', async function() {
            let bad = await openNet(srv.port, '?token=denied')
            assert.strictEqual(bad.status, 401)
            bad.close()
        })

    })


    describe('〈W6〉連線設定: 不寫回opt、握手token之解碼', function() {

        it('opt.port未給: 伺服器要求8080, 不寫回opt.port', async function() {
            let srv = await boot({})
            let e = srv.events.find(function(x) {
                return x.ev === 'ctor'
            })
            assert.strictEqual(e.optPort, '__undefined__', 'opt.port未被寫回')
            assert.strictEqual(e.sameKeys, true, 'opt之鍵集未改變')
            assert.strictEqual(srv.events.find(function(x) {
                return x.ev === 'listen'
            }).port, 8080)
            await finish(srv)
        })

        it('已凍結之opt: 不因寫回而拋錯, 伺服器正常運作', async function() {
            let srv = await boot({ freeze: true })
            let e = srv.events.find(function(x) {
                return x.ev === 'ctor'
            })
            assert.strictEqual(e.ok, true)
            await healthy(srv)
            await finish(srv)
        })

        //握手token經encodeURIComponent帶入, 伺服端解碼後與每則訊息之token相同
        let tokens = ['a=b', 'a&b', '100%', '%41', 'a+b', 'a b', '中文token', '日本語=&%+ 😀', '?x#y', '=', '&', '%', '+', '*', 'x=1&token=2', ' lead', 'trail ']
        tokens.forEach(function(t) {
            it(`token ${JSON.stringify(t)}: 握手與每則訊息之authenticate皆收到相同值`, async function() {
                let srv = await boot({})
                let c = await openWs(srv.port, t)
                let r = await c.rpc('pub', null, t)
                assert.strictEqual(r.output, 'pub')

                //authenticate事件經子行程之stdout回報, 與ws之握手與回覆分屬兩條通道: 先等該呼叫之函數被執行事件(其前之authenticate事件皆已讀入)再斷言內容
                await waitCount(srv, isCall('pub'), 1, 'pub call event')
                assert.deepStrictEqual(await authTokens(srv, 2), [t, t])
                c.close()
                await finish(srv)
            })
        })

        //舊版使用者端不編碼token: 不含&、%、#之字面token仍得相同值(+視為字面之+, =保留)
        let legacy = ['abc==', 'a+b/c=', 'a=b', 'plain-token_1.2', '中文']
        legacy.forEach(function(t) {
            it(`舊版使用者端未編碼之token ${JSON.stringify(t)}: 握手收到相同值`, async function() {
                let srv = await boot({})
                let c = await openWs(srv.port, t, { query: `?token=${t}` })
                assert.deepStrictEqual(await authTokens(srv, 1), [t])
                c.close()
                await finish(srv)
            })
        })

        it('握手網址未帶token: authenticate收到空字串', async function() {
            let srv = await boot({})
            for (let q of ['', '?', '?token=', '?other=1']) {
                srv.events.length = 0
                let c = await openWs(srv.port, 'u', { query: q })
                c.close()

                //authenticate事件經子行程之stdout回報, 與握手之101分屬兩條通道: 先等其出現再斷言(每輪開始前清空事件, 上一輪之事件已於其輪內等到, 不會遲到而混入)
                assert.deepStrictEqual(await authTokens(srv, 1), [''], q)
            }
            await finish(srv)
        })

        //請求路徑不影響token之取得: 自第一個?之後取至#為止; 以net送出, 使請求列與所寫者相同
        let targets = [
            ['//?token=ok', 'ok'], ['//srv/x?token=ok', 'ok'], ['//a:b/?token=ok', 'ok'], ['//%zz/?token=ok', 'ok'], ['///?token=ok', 'ok'],
            ['/a//b?x=1&token=ok', 'ok'], ['/x?token=ok#a', 'ok'], ['/x?token=ok#?token=no', 'ok'], ['/x?token=a?b', 'a?b'], ['/x?a=?token=no', ''], ['/x??token=no', ''],
            ['//', ''], ['//srv/x', ''],
        ]
        it(`請求路徑以//起首與其餘不尋常之請求目標(${targets.map((v) => v[0]).join(' ')}): authenticate照常收到所帶之token, 未帶者為空字串`, async function() {
            let srv = await boot({})
            for (let [target, token] of targets) {
                srv.events.length = 0
                let raw = await openNet(srv.port, target.slice(1))
                assert.strictEqual(raw.status, 101, target)
                assert.deepStrictEqual(await authTokens(srv, 1), [token], target)
                raw.close()
            }
            await healthy(srv)
            await finish(srv)
        })

    })


    describe('〈W7〉port: 給了而無效即拒, 未給為8080', function() {

        let bad = [
            ['負數', -1], ['70000', 70000], ['65536', 65536], ['小數', 1.5], ['字串abc', 'abc'], ['字串0x10', '0x10'], ['空字串', ''],
            ['Infinity', { $ref: 'Infinity' }], ['-Infinity', { $ref: '-Infinity' }], ['NaN', { $ref: 'NaN' }], ['true', true], ['false', false], ['物件', {}], ['陣列', [8080]], ['字串小數', '80.5'],
        ]
        bad.forEach(function([name, v]) {
            it(`port為${name}: 以固定訊息reject, 不建立伺服器, 不取預設`, async function() {
                let s = await startChild({ opt: { port: v } })
                let e = await s.waitEvent(function(x) {
                    return x.ev === 'ctor'
                }, 'ctor')
                assert.strictEqual(e.ok, false)
                assert.strictEqual(e.message, 'invalid opt.port: must be an integer from 0 to 65535')
                assert.strictEqual(s.count(function(x) {
                    return x.ev === 'listen'
                }), 0, 'no server created')
                await s.quit()
            })
        })

        let good = [['0', 0, 0], ['字串型之0', '0', 0], ['整數', 18081, 18081], ['字串型整數', '18082', 18082], ['1', 1, 1], ['65535', 65535, 65535], ['帶空白之字串', ' 18083 ', 18083]]
        good.forEach(function([name, v, expected]) {
            it(`port為${name}: 傳給listen之埠為${expected}, 不寫回opt`, async function() {
                let s = await boot({ opt: { port: v } })
                assert.strictEqual(s.events.find(function(x) {
                    return x.ev === 'listen'
                }).port, expected)
                let e = s.events.find(function(x) {
                    return x.ev === 'ctor'
                })
                assert.strictEqual(e.optPort, v, 'opt.port維持呼叫端給的值')
                await finish(s)
            })
        })

        it('port為null或未給: 取8080', async function() {
            for (let v of [null, { $ref: 'undefined' }]) {
                let s = await boot({ opt: { port: v } })
                assert.strictEqual(s.events.find(function(x) {
                    return x.ev === 'listen'
                }).port, 8080)
                await finish(s)
            }
        })

    })


    describe('〈W8〉opt之讀取', function() {

        //undefined與null視為未給而取各鍵預設(不建立於此清單)
        ;[['undefined', { $ref: 'undefined' }], ['null', null]].forEach(function([name, v]) {
            it(`opt為${name}: 視為未給, 以各鍵預設建立伺服器(埠8080、監聽全部介面、不驗證而以console.warn提示一次、無函數、接收上限104857600、無opt無效鍵之警告)`, async function() {
                let s = await boot({ rawOpt: v })
                let e = s.events.find(function(x) {
                    return x.ev === 'ctor'
                })
                assert.strictEqual(e.ok, true)
                assert.deepStrictEqual(s.of('listen').map((x) => [x.port, x.host, x.n]), [[8080, '__undefined__', 1]], '只給port, 不把host傳給下層')
                let c = await openWs(s.port, 'anything')
                let r = await c.rpc('getFuncs', null, 'anything')
                assert.deepStrictEqual(r.output, { sys: 'sys', funcs: [] })
                let u = await s.waitEvent(function(x) {
                    return x.ev === 'upgrade'
                }, 'upgrade')
                assert.strictEqual(u.maxPayload, 104857600)
                assert.strictEqual(s.of('funLog').length, 0)
                assert.strictEqual(flat(s.err).trim(), `${NOTICE} { fn: '${TAG}', reason: 'noAuthenticate' }`)
                c.close()
                await finish(s)
            })
        })

        let bad = [['數字', 5], ['字串', 'abc'], ['陣列', []], ['函數', { $ref: 'fn' }], ['true', true], ['類別實例', { $ref: 'instance' }], ['已撤銷之Proxy', { $ref: 'revoked' }]]
        bad.forEach(function([name, v]) {
            it(`opt為${name}: 以固定訊息reject(不同步拋錯), 不建立伺服器`, async function() {
                let s = await startChild({ rawOpt: v })
                let e = await s.waitEvent(function(x) {
                    return x.ev === 'ctor'
                }, 'ctor')
                assert.strictEqual(e.ok, false)
                assert.strictEqual(e.pm, true)
                assert.strictEqual(e.message, 'invalid opt: must be a readable object')
                assert.strictEqual(s.count(function(x) {
                    return x.ev === 'listen'
                }), 0)
                await s.quit()
            })
        })

        it('funcs給了非物件(字串、陣列、數字): 視為未給(清單為空), 不拋錯', async function() {
            for (let v of ['abc', [1], 5, true]) {
                let s = await boot({ opt: { funcs: v } })
                let c = await openWs(s.port, 'u')
                let r = await c.rpc('getFuncs', null, 'u')
                assert.deepStrictEqual(r.output, { sys: 'sys', funcs: [] })
                c.close()
                await finish(s)
            }
        })

        it('未給funcs: 清單為空', async function() {
            let s = await boot({ optNoKeys: ['funcs'] })
            let c = await openWs(s.port, 'u')
            let r = await c.rpc('getFuncs', null, 'u')
            assert.deepStrictEqual(r.output, { sys: 'sys', funcs: [] })
            c.close()
            await finish(s)
        })

        it('opt.debug為true時: 無效之onClientChange經funLog警告(固定詞彙, 不含傳入之值)', async function() {
            let s = await boot({ onClientChange: 'none', opt: { debug: true, onClientChange: 'SECRET-VALUE-7731' } })
            let e = s.events.find(function(x) {
                return x.ev === 'funLog'
            })
            assert.ok(e, 'warning reported')
            assert.strictEqual(e.msg, '[w-comor-websocket WComorWebsocketServer] invalid opt.onClientChange: must be a function, using default none')
            assert.strictEqual(JSON.stringify(s.events).includes('SECRET-VALUE-7731'), false)
            await finish(s)
        })

        it('opt.debug為true時: 無效之maxMessageBytes與funcs之警告帶預設值說明(固定詞彙, 不含傳入之值)', async function() {
            let s = await boot({ opt: { debug: true, maxMessageBytes: 'SECRET-VALUE-7732', funcs: 'SECRET-VALUE-7733' } })
            let msgs = s.events.filter(function(x) {
                return x.ev === 'funLog'
            }).map(function(x) {
                return x.msg
            })
            let tag = '[w-comor-websocket WComorWebsocketServer]'
            assert.ok(msgs.includes(`${tag} invalid opt.maxMessageBytes: must be an integer from 1 to 2147483647, using default 104857600`), msgs.join(' | '))
            assert.ok(msgs.includes(`${tag} invalid opt.funcs: must be a plain object, using default none`), msgs.join(' | '))
            assert.strictEqual(JSON.stringify(s.events).includes('SECRET-VALUE-773'), false)
            await finish(s)
        })

        it('opt.debug未給: 無效之onClientChange不警告', async function() {
            let s = await boot({ onClientChange: 'none', opt: { onClientChange: 'abc' } })
            assert.strictEqual(s.count(function(x) {
                return x.ev === 'funLog'
            }), 0)
            await finish(s)
        })

    })


    describe('〈W9〉單則訊息之接收上限(opt.maxMessageBytes)', function() {

        //msgOfBytes, 組一則JSON訊息使其UTF-8位元組數恰為n
        function msgOfBytes(n) {
            let base = JSON.stringify({ token: 'u', _id: 'big', func: 'echo', input: '' })
            let pad = n - Buffer.byteLength(base)
            return JSON.stringify({ token: 'u', _id: 'big', func: 'echo', input: 'a'.repeat(pad) })
        }

        it('傳給ws之maxPayload: 未給為104857600, 給了1至2147483647之整數(含字串型)採用, 無效者(含超出上界而會被ws以32位元截斷者)取預設', async function() {
            let cases = [
                [{ $ref: 'undefined' }, 104857600], [null, 104857600], [2048, 2048], ['4096', 4096], [1, 1], [2147483647, 2147483647],
                [2147483648, 104857600], [3000000000, 104857600], [4294967296, 104857600], [4294967297, 104857600],
                [0, 104857600], [-5, 104857600], [1.5, 104857600], ['abc', 104857600], [{ $ref: 'NaN' }, 104857600], [{ $ref: 'Infinity' }, 104857600], [{}, 104857600], [true, 104857600], ['', 104857600],
            ]
            for (let [v, expected] of cases) {
                let s = await boot({ opt: { maxMessageBytes: v } })
                let c = await openWs(s.port, 'u')

                //upgrade事件經子行程之stdout回報, 與握手之101分屬兩條通道: 先等其出現再斷言內容
                let e = await s.waitEvent(function(x) {
                    return x.ev === 'upgrade'
                }, 'upgrade event')
                assert.strictEqual(e.maxPayload, expected, JSON.stringify(v))
                c.close()
                await finish(s)
            }
        })

        it('恰為上限之訊息被處理, 超過上限1位元組者該連線被關閉(碼1009), 行程不結束, 其他連線不受影響', async function() {
            await single({ opt: { maxMessageBytes: 1024 } }, async function(srv) {
                let other = await openWs(srv.port, 'u')
                let ok = await openWs(srv.port, 'u')
                ok.send(msgOfBytes(1024))
                let r = await ok.waitMsg(function(m) {
                    return m._id === 'big'
                })
                assert.strictEqual(r.output.length > 900, true)
                let over = await openWs(srv.port, 'u')
                over.send(msgOfBytes(1025))
                await over.waitClosed()
                assert.strictEqual(over.closeCode(), 1009)
                assert.strictEqual((await other.rpc('pub', null, 'u')).output, 'pub')
                other.close()
                ok.close()
            })
        })

        it('壓縮前與壓縮後之大小皆不得超過上限: 只有壓縮後超過者與只有壓縮前超過者皆被關閉(碼1009); 對照: 同一則訊息不壓縮者被處理', async function() {
            let grow = JSON.stringify({ token: 'u', _id: 'big', func: 'echo', input: 'q7Zp2LxV9cRk4TbN1wGy6HsJ0dMf8AeU3' })
            let limit = Buffer.byteLength(grow)
            let zipped = (s) => zlib.deflateRawSync(s, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).length - 4 //傳輸時去掉末4位元組
            assert.ok(zipped(grow) > limit)
            assert.ok(zipped(msgOfBytes(limit + 1000)) < limit)
            await single({ opt: { maxMessageBytes: limit } }, async function(srv) {
                for (let [msg, compress, isOk] of [[grow, false, true], [grow, true, false], [msgOfBytes(limit + 1000), true, false]]) {
                    let c = await openWs(srv.port, 'u', { ws: { perMessageDeflate: { threshold: 0 } } })
                    c.ws.send(msg, { compress })
                    if (isOk) {
                        await c.waitMsg((m) => m._id === 'big')
                        c.close()
                    }
                    await c.waitClosed()
                    assert.strictEqual(c.closeCode() === 1009, !isOk, `${msg.length} ${compress} ${c.closeCode()}`)
                }
            })
        })

        it('超過上限且之後仍持續送資料之連線: 行程不結束', async function() {
            await single({ opt: { maxMessageBytes: 2048 } }, async function(srv) {
                let bad = await openNet(srv.port)
                bad.send(frame({ opcode: 1, payload: Buffer.alloc(5000, 0x61) }))
                bad.send(frame({ opcode: 1, payload: 'more' }))
                await bad.waitClose()
            })
        })

        it('未給時預設104857600: 數MB之訊息仍被處理', async function() {
            await single({}, async function(srv) {
                let c = await openWs(srv.port, 'u')
                let r = await c.rpc('echo', 'x'.repeat(3 * 1024 * 1024), 'u', 15000)
                assert.strictEqual(r.output.length, 3 * 1024 * 1024)
                c.close()
            })
        })

    })


    describe('〈REG〉合法呼叫之傳輸格式與結果不變', function() {

        it('一般呼叫: 回覆欄位為_id、output, 結果正確', async function() {
            await single({}, async function(srv) {
                let c = await openWs(srv.port, 'u')
                c.send({ token: 'u', _id: 'r1', func: 'grp.add', input: { a: 1, b: 2 } })
                let r = await c.waitMsg(function(m) {
                    return m._id === 'r1'
                })
                assert.deepStrictEqual(r, { _id: 'r1', output: 3 })
                c.close()
            })
        })

        it('getFuncs: 回覆之output為{ sys, funcs }', async function() {
            await single({}, async function(srv) {
                let c = await openWs(srv.port, 'u')
                let r = await c.rpc('getFuncs', null, 'u')
                assert.deepStrictEqual(Object.keys(r.output), ['sys', 'funcs'])
                assert.strictEqual(r.output.sys, 'sys')
                c.close()
            })
        })

        it('多條連線並行呼叫: 各自得到自己之結果', async function() {
            await single({}, async function(srv) {
                let cs = []
                for (let i = 0; i < 5; i++) {
                    cs.push(await openWs(srv.port, 'u'))
                }
                let rs = await Promise.all(cs.map(function(c, i) {
                    return c.rpc('echo', { i }, 'u')
                }))
                assert.deepStrictEqual(rs.map(function(r) {
                    return r.output.i
                }), [0, 1, 2, 3, 4])
                cs.forEach(function(c) {
                    c.close()
                })
            })
        })

        it('握手時authenticate為Promise且延遲落定: 連線仍成功', async function() {
            await single({}, async function(srv) {
                let c = await openWs(srv.port, 'a:late:100:true')
                assert.strictEqual((await c.rpc('pub', null, 'u')).output, 'pub')
                await srv.sync()
                assert.strictEqual(srv.of('late').length, 1)
                c.close()
            })
        })

    })

})
