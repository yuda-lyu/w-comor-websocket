//測試用子行程: 起本套件伺服器(受測原始碼路徑與設定經環境變數CW_CFG傳入), 事件以單行JSON({"ev":...})輸出至stdout, stdin收到quit即以離開碼0結束
//CW_CFG之pool為true時不自行建立伺服器, 改依stdin之boot指令於同一行程內建立任意個(各案不必各起一個行程), 其事件帶id
//stdin之每行為一個指令: quit, 或JSON({"cmd":...}): boot、close(關閉伺服器; 帶ticks者先放行扣住之檢查, 隔該次數之微任務才關閉, 並以closing事件回報當下之連線數)、emitError(使該伺服器於啟動後發出error)、sync(回報一筆sync事件, 用於同步stdout)
//刻意不安裝unhandledRejection與uncaughtException處理器: 遠端輸入使行程結束時, 離開碼即為證據
import net from 'net'
import vm from 'vm'
import { pathToFileURL } from 'url'
import { WebSocketServer } from 'ws'
import get from 'lodash-es/get.js'
import * as nsFuncs from './comorWsNsFuncs.mjs'


let cfg0 = JSON.parse(process.env.CW_CFG)


function emitLine(o) {
    process.stdout.write(JSON.stringify(o) + '\n')
}


//safe, 事件內之值轉為可輸出者
function safe(v) {
    return v === undefined ? '__undefined__' : v
}


//leakText, 夾具拋出之錯誤訊息: 含哨兵字樣與憑證, 供斷言不外洩與已遮蔽
function leakText(what) {
    return `SECRET-MARK-${what} ws://admin:Sup3rSecret@db.local/x`
}


//textOfDetail, funLog第3引數之文字
function textOfDetail(v) {
    if (v === undefined) {
        return '__undefined__'
    }
    return v instanceof Error ? `${v.name}: ${v.message}` : `${typeof v}: ${String(v)}`
}


//authValues, authenticate之各種結果
let authValues = {
    'true': true,
    'false': false,
    'undef': undefined,
    'null': null,
    'zero': 0,
    'empty': '',
    'one': 1,
    'strtrue': 'true',
    'strfalse': 'false',
    'obj': {},
    'objerr': { err: 'x' },
    'arr': [],
    'boxtrue': Object(true),
}


//filterValues, filterFuncs之各種結果
function filterValues(fs) {
    let hostile = ['pub']
    Object.defineProperty(hostile, 0, {
        enumerable: true,
        get() {
            throw new Error(leakText('filterFuncs'))
        },
    })
    return {
        'all': fs,
        'undef': undefined,
        'null': null,
        'str': 'pub',
        'arrlike': { length: 1, 0: 'pub' },
        'num': 5,
        'obj': {},
        hostile,
    }
}


//rejectValues, 檢查函數之特殊拒絕值
function rejectValues() {
    let revoked = Proxy.revocable({}, {})
    revoked.revoke()
    return {
        'undef': undefined,
        'revoked': revoked.proxy,
        'codegetter': Object.defineProperty({}, 'code', {
            get() {
                throw new Error('code getter failed')
            },
        }),
        'cancelled': { reason: 'cancelled' },
        'timeoutcode': { code: 'TIMEOUT' },
    }
}


//decode, 設定值之特殊值
function decode(v) {
    if (v !== null && typeof v === 'object' && !Array.isArray(v) && typeof v.$ref === 'string') {
        let make = {
            'undefined': () => undefined,
            'NaN': () => NaN,
            'Infinity': () => Infinity,
            '-Infinity': () => -Infinity,
            'instance': () => new (class Foo {})(),
            'fn': () => function() {},
            'revoked': () => rejectValues()['revoked'],

            //以下為opt.funcs之各種形狀, 可呼叫者皆為名稱pub之函數
            'nullproto': () => Object.assign(Object.create(null), { pub: async () => 'pub' }),
            'namespace': () => nsFuncs,
            'instancefn': () => Object.assign(new (class Foo {})(), { pub: async () => 'pub' }),
            'create': () => Object.assign(Object.create({ inheritedFn: async () => 'inherited' }), { pub: async () => 'pub' }),
            'map': () => new Map([['pub', async () => 'pub']]),
            'getter': () => Object.defineProperty({ pub: async () => 'pub' }, 'bad', {
                enumerable: true,
                get() {
                    throw new Error(leakText('funcs'))
                },
            }),
        }
        return make[v.$ref]()
    }
    return v
}


//building, 正在建立之伺服器: listen於建構當下同步呼叫, 故可由此得知屬於哪一個; owners為各http伺服器所屬者
let building = null
let owners = new WeakMap()


//listen, 記錄伺服器要求之埠與位址及實際監聽者; cfg.forcePort有值時改綁本機測試埠(測試不綁8080等預設埠)
let origListen = net.Server.prototype.listen
net.Server.prototype.listen = function(...args) {
    if (building === null) {
        return origListen.apply(this, args)
    }
    let { cfg, emit } = building
    building.server = this
    owners.set(this, building)
    emit({ ev: 'listen', port: safe(args[0]), host: safe(args[1]), n: args.length })
    this.once('listening', () => {
        emit({ ev: 'listening', port: this.address().port, address: this.address().address })
    })
    this.once('close', () => {
        emit({ ev: 'serverClose' }) //埠已釋放且全部TCP連線皆已結束
    })
    if (cfg.forcePort) {
        args[0] = cfg.forcePort
        args[1] = '127.0.0.1'
    }
    return origListen.apply(this, args)
}


//upgrade, 記錄每次握手時伺服器採用之maxPayload(驗證opt.maxMessageBytes是否傳給ws)
let origUpgrade = WebSocketServer.prototype.handleUpgrade
WebSocketServer.prototype.handleUpgrade = function(...args) {
    let b = owners.get(this._server)
    if (b) {
        b.emit({ ev: 'upgrade', maxPayload: this.options.maxPayload })
    }
    return origUpgrade.apply(this, args)
}


//timer, cfg.timers為true時記錄計時器之毫秒數而不必等其逾時: timer為檢查函數之時限(wsemi pmTimeout所起者), closeTimer為伺服器close()等待各連線關閉之時限
if (cfg0.timers) {
    let origTimer = global.setTimeout
    global.setTimeout = function(fn, ms, ...rest) {
        let stack = new Error().stack || ''
        if (/pmTimeout/.test(stack)) {
            emitLine({ ev: 'timer', ms })
        }
        else if (/WComorWebsocketServer\.mjs[:\d]*\)?\n.*genClose\.mjs/.test(stack)) {
            emitLine({ ev: 'closeTimer', ms })
        }
        return origTimer(fn, ms, ...rest)
    }
}


//watchdog, 測試異常時自行結束; unref使其不阻止行程自然結束(供驗關閉後行程可自行結束)
setTimeout(function() {
    process.exit(3)
}, cfg0.pool ? 600000 : 90000).unref()


//build, 依cfg建立一個伺服器, 回傳{ server(http伺服器), close }; 建立之結果以ctor事件回報
async function build(cfg, emit) {


    //funcs
    let own = {
        'pub': async function() {
            emit({ ev: 'call', name: 'pub' })
            return 'pub'
        },
        'adm': async function() {
            emit({ ev: 'call', name: 'adm' })
            return 'ADMIN-RAN'
        },
        'echo': async function(input) {
            return input
        },
        'grp.add': async function(input) {
            return input.a + input.b
        },
        'slow': async function(input) {
            await new Promise(function(resolve) {
                setTimeout(resolve, input.ms)
            })
            return input.v
        },
        'boom': async function() {
            throw new Error('func failed')
        },
        'boomSync': function() {
            throw new Error('sync failed')
        },
        'boomCode': async function() {
            let e = new Error('coded failure')
            e.code = 'E_CODED'
            e.name = 'CodedError'
            throw e
        },
        'boomCodeNum': async function() {
            let e = new Error('num coded')
            e.code = 42
            throw e
        },
        'boomStr': async function() {
            // eslint-disable-next-line no-throw-literal
            throw 'plain string failure' //夾具: 伺服器端函數可能拋出非Error之值
        },
        'boomObj': async function() {
            // eslint-disable-next-line no-throw-literal
            throw { a: 1 } //夾具: 伺服器端函數可能拋出非Error之值
        },
        'boomNull': function() {
            return Promise.reject(null)
        },
        'boomUndef': function() {
            return Promise.reject(undefined)
        },
        'boomNum': function() {
            return Promise.reject(7)
        },
        'boomEmptyMsg': async function() {
            let e = new Error('')
            e.name = 'EmptyMsgError'
            throw e
        },
        'boomHostileStr': function() {
            return Promise.reject({
                toString() {
                    throw new Error('toString failed')
                },
                toJSON() {
                    throw new Error('toJSON failed')
                },
            })
        },
        'boomGetter': function() {
            let e = new Error('m')
            Object.defineProperty(e, 'message', {
                get() {
                    throw new Error('getter failed')
                },
            })
            return Promise.reject(e)
        },
        'boomProxy': function() {
            let p = Proxy.revocable({}, {})
            p.revoke()
            return Promise.reject(p.proxy)
        },
        'boomMsg': async function(input) {
            throw new Error(input.msg)
        },
        'boomMsgStr': async function(input) {
            throw input.msg
        },
        'zero': async function() {
            return 0
        },
        'no': async function() {
            return false
        },
        'empty': async function() {
            return ''
        },
        'nul': async function() {
            return null
        },
        'undef': async function() {
            return undefined
        },
        'big': async function() {
            return 10n
        },
        'circ': async function() {
            let a = {}
            a.a = a
            return a
        },
        'hostileOut': async function() {
            return {
                toJSON() {
                    throw new Error('toJSON failed')
                },
            }
        },
        'nonfn': 5,
        'nested': { not: 'a function' },
    }
    let funcs = own
    if (cfg.plain) {

        //plain, 只含合法呼叫之函數(新舊版互通之測試用)
        funcs = {
            'pub': own['pub'],
            'echo': own['echo'],
            'grp.add': own['grp.add'],
            'slow': own['slow'],
        }

    }

    //lastClients, onClientChange最近一次收到之連線(供drop之函數於回覆前中斷連線)
    let lastClients = []
    if (cfg.extra === 'x') {

        //x, 名稱恰為'x'之函數(驗請求缺func時不得退為呼叫'x')
        funcs = Object.assign({}, funcs, {
            'x': async function() {
                return 'X-RAN'
            },
        })

    }
    else if (cfg.extra === 'drop') {

        //dropAndReply, 回覆前先中斷該連線之底層socket(驗回覆送出失敗不使行程結束)
        funcs = Object.assign({}, funcs, {
            'dropAndReply': async function() {
                for (let c of lastClients) {
                    c._socket.destroy()
                }
                return 'dropped'
            },
        })

    }
    else if (cfg.extra === 'probe') {

        //probe, 供診斷出口與回覆形狀之案使用: break系列只對最近一條連線之下一次存取或送出生效一次, 其後復原
        let last = function() {
            return lastClients[lastClients.length - 1]
        }
        funcs = Object.assign({}, funcs, {
            'retErr': async function() { //正常回傳含err鍵之物件: 屬結果, 不是失敗
                return { err: 'x' }
            },
            'slowMark': async function(input) {
                emit({ ev: 'call', name: 'slowMark' })
                await new Promise(function(resolve) {
                    setTimeout(resolve, input.ms)
                })
                emit({ ev: 'done', name: 'slowMark' })
                return 'slow-result'
            },
            'breakReady': async function() { //回覆前讀取連線狀態即拋錯(處理請求時未料之拋錯無法由公開輸入觸發, 以此注入)
                let c = last()
                Object.defineProperty(c, 'readyState', {
                    configurable: true,
                    get() {
                        delete c.readyState
                        throw new Error(leakText('execFunction'))
                    },
                })
                return 'never-sent'
            },
            'breakSend': async function() { //回覆送出時同步拋錯
                let c = last()
                c.send = function() {
                    delete c.send
                    throw new Error(leakText('send sync'))
                }
                return 'never-sent'
            },
            'breakSendCb': async function() { //回覆送出後以錯誤呼叫其回呼
                let c = last()
                c.send = function(payload, cb) {
                    delete c.send
                    cb(new Error(leakText('send callback')))
                }
                return 'never-sent'
            },
        })

    }


    //conv, 錯誤值轉換與回傳值無法傳輸之各列(cfg.extra為'conv'時併入, 不改動預設之函數清單)
    //SECRET-SOURCE-MARK僅出現於函數原始碼內, SECRET-SYMBOL僅出現於Symbol之描述, Sup3rSecret僅出現於憑證: 回覆之原始文字出現任一即外洩
    /* eslint-disable no-throw-literal */ //夾具: 伺服器端函數可能拋出非Error之值
    function fnWithSource() {
        return 'SECRET-SOURCE-MARK'
    }
    function errWith(props) {
        return Object.assign(new Error('coded'), props)
    }
    let conv = {
        //函數丟出或拒絕之值
        'boomFn': async function() {
            throw fnWithSource
        },
        'boomArrow': async function() {
            throw () => 'SECRET-SOURCE-MARK'
        },
        'boomClass': async function() {
            throw class SecretClass {
                m() {
                    return 'SECRET-SOURCE-MARK'
                }
            }
        },
        'boomMsgFn': async function() {
            throw { message: fnWithSource }
        },
        'boomCred': async function() {
            throw new Error('connect mongodb://admin:Sup3rSecret@db.local/x')
        },
        'boomCredJson': async function() {
            throw { toJSON: () => ({ url: 'mongodb://admin:Sup3rSecret@db.local/x' }) }
        },
        'boomObjMsg': async function() {
            throw { message: 'm', code: 'E1' }
        },
        'boomCodeEmpty': async function() {
            throw errWith({ code: '' })
        },
        'boomCodeNaN': async function() {
            throw errWith({ code: NaN })
        },
        'boomCodeInf': async function() {
            throw errWith({ code: Infinity })
        },
        'boomCodeNegInf': async function() {
            throw errWith({ code: -Infinity })
        },
        'boomCodeZero': async function() {
            throw errWith({ code: 0 })
        },
        'boomVm': async function() {
            throw vm.runInNewContext('new RangeError("vm realm failure")')
        },
        'boomBool': async function() {
            throw true
        },
        'boomArr': async function() {
            throw [1, 2]
        },
        'boomEmptyStr': async function() {
            throw ''
        },
        'boomNaN': async function() {
            throw NaN
        },
        'boomCircThrow': async function() {
            let a = { a: 1 }
            a.self = a
            throw a
        },

        //回傳值
        'fnOut': async function() {
            return fnWithSource
        },
        'classOut': async function() {
            return class SecretClass {
                m() {
                    return 'SECRET-SOURCE-MARK'
                }
            }
        },
        'symOut': async function() {
            return Symbol('SECRET-SYMBOL')
        },
        'toJsonUndefOut': async function() {
            return { toJSON: () => undefined }
        },
        'toJsonFnOut': async function() {
            return { toJSON: () => fnWithSource }
        },
        'bigNestedOut': async function() {
            return { a: [1, { b: 10n }] }
        },
        'toJsonGetterThrowOut': async function() {
            return {
                get toJSON() {
                    throw new Error('toJSON getter failed')
                },
            }
        },
        'dateOut': async function() {
            return new Date(0)
        },
        'toJsonValOut': async function() {
            return { toJSON: () => ({ k: 1 }) }
        },
        'toJsonNullOut': async function() {
            return { toJSON: () => null }
        },
        'fnMemberOut': async function() {
            return { a: fnWithSource, s: Symbol('SECRET-SYMBOL'), b: 1 }
        },
        'getterCountOut': async function() { //存取器每被讀一次加1: 回覆之值為1表示回傳值只序列化一次
            let n = 0
            return {
                get n() {
                    n += 1
                    return n
                },
            }
        },
    }
    /* eslint-enable no-throw-literal */
    if (cfg.extra === 'conv') {
        funcs = Object.assign({}, funcs, conv)
    }


    //seqAt, 時序token(seq:<每次之字母>:<識別>)第n次呼叫之字母, 超出者取末字; 各伺服器各自計數
    let seqs = new Map()
    function seqAt(kind, t) {
        let pat = t.split(':')[1]
        let k = `${kind}|${t}`
        let n = seqs.get(k) || 0
        seqs.set(k, n + 1)
        return pat[Math.min(n, pat.length - 1)]
    }


    //checkResult, 檢查函數之結果(authenticate與filterFuncs共用): d:<名稱>直接回傳, p:<名稱>以Promise回傳, x:<名稱>以該值拒絕, never永不落定, late:<毫秒>:<名稱>延後resolve, hold:<名稱>扣住至帶ticks之close指令才resolve; 不屬此類者回null
    function checkResult(t, values, what) {
        let [kind, name, name2] = t.split(':')
        if (kind === 'never') {
            return { r: new Promise(function() {}) }
        }
        if (kind === 'hold') {
            return {
                r: new Promise(function(resolve) {
                    me.holds.push(function() {
                        resolve(values[name])
                    })
                })
            }
        }
        if (kind === 'late') {
            return {
                r: new Promise(function(resolve) {
                    setTimeout(function() {
                        emit({ ev: 'late', name: name2 })
                        resolve(values[name2])
                    }, Number(name))
                })
            }
        }
        if (kind === 'laterej') {
            return {
                r: new Promise(function(resolve, reject) {
                    setTimeout(function() {
                        emit({ ev: 'late', name: 'reject' })
                        reject(new Error(leakText(what)))
                    }, Number(name))
                })
            }
        }
        if (kind === 'x') {
            return { r: Promise.reject(rejectValues()[name]) }
        }
        if (kind === 'd' && name === 'throw') {
            throw new Error(leakText(what))
        }
        if (kind === 'p' && name === 'throw') {
            return { r: Promise.reject(new Error(leakText(what))) }
        }
        if (kind === 'd') {
            return { r: values[name] }
        }
        if (kind === 'p') {
            return { r: Promise.resolve(values[name]) }
        }
        return null
    }


    //authenticate, 依token決定行為; 每次呼叫皆記錄
    function authenticate(t) {
        if (t !== null && typeof t === 'object') { //物件(可能為無法再序列化者): 一律不通過, 事件不帶其值
            emit({ ev: 'auth', token: '__object__' })
            return Promise.resolve(false)
        }
        emit({ ev: 'auth', token: safe(t) })
        if (typeof t === 'string' && t.startsWith('a:')) {
            return checkResult(t.slice(2), authValues, 'authenticate').r
        }
        if (typeof t === 'string' && t.startsWith('seq:')) {
            return Promise.resolve(seqAt('auth', t) === 't')
        }
        if (t === 'syncthrow') {
            throw new Error('auth sync failed')
        }
        if (t === 'nonpm-true') {
            return true
        }
        if (t === 'nonpm-false') {
            return false
        }
        if (t === 'nonpm-undef') {
            return undefined
        }
        if (t === 'nonpm-str') {
            return 'yes'
        }
        if (t === 'rej') {
            return Promise.reject(new Error('auth rejected'))
        }
        if (t === 'rejnull') {
            return Promise.reject(null)
        }
        if (t === 'bad') {
            return (async function() {
                throw new Error('auth down')
            })()
        }
        if (t === 'denied' || (typeof t === 'string' && t.startsWith('deny:'))) {
            return Promise.resolve(false)
        }
        if (t === 'truthy') {
            return Promise.resolve('yes')
        }
        if (t === 'zero') {
            return Promise.resolve(0)
        }
        return Promise.resolve(true)
    }


    //filterFuncs, 依token決定行為; 每次呼叫皆記錄
    function filterFuncs(t, fs) {
        emit({ ev: 'filter', token: safe(t), n: fs.length, isArr: Array.isArray(fs) })
        if (typeof t === 'string' && t.startsWith('f:')) {
            return checkResult(t.slice(2), filterValues(fs), 'filterFuncs').r
        }
        if (typeof t === 'string' && t.startsWith('fseq:')) { //a為全部, p為只有pub, x為拒絕
            let k = seqAt('filter', t)
            return k === 'x' ? Promise.reject(new Error(leakText('filterFuncs'))) : Promise.resolve(k === 'a' ? fs : ['pub'])
        }
        return filterByName(t, fs)
    }
    async function filterByName(t, fs) {
        if (t === 'guest') {
            return fs.filter(function(x) {
                return x === 'pub'
            })
        }
        if (t === 'mutate') {
            fs.length = 0
            return fs
        }
        if (t === 'ffail') {
            throw new Error('filter failed')
        }
        if (t === 'fnonarr') {
            return 'pub'
        }
        if (t === 'fnull') {
            return null
        }
        if (t === 'fextra') {
            return fs.concat(['nope', '__proto__', 'toString', 'constructor'])
        }
        if (t === 'fnonstr') {
            return ['pub', 5, null, { a: 1 }]
        }
        if (t === 'fnone') {
            return []
        }
        return fs
    }


    //emitLog, 回報funLog之各引數: n為引數個數, detail為第3引數之文字
    function emitLog(args) {
        emit({ ev: 'funLog', msg: args[0], info: args[1], n: args.length, detail: textOfDetail(args[2]) })
    }


    let opt = { funcs }
    if (cfg.funLog === 'throw') {
        opt.funLog = function(...args) {
            emitLog(args)
            throw new Error('funLog failed')
        }
    }
    else if (cfg.funLog === 'reject') {
        opt.funLog = function(...args) {
            emitLog(args)
            return Promise.reject(new Error('funLog rejected'))
        }
    }
    else if (cfg.funLog !== false) {
        opt.funLog = function(...args) {
            emitLog(args)
        }
    }
    if (cfg.auth !== false) {
        opt.authenticate = authenticate
    }
    if (cfg.filter !== false) {
        opt.filterFuncs = filterFuncs
    }
    if (cfg.onClientChange === 'ok' || cfg.onClientChange === undefined) {
        opt.onClientChange = function(clients, o) {
            lastClients = clients
            emit({ ev: 'clients', n: clients.length, sameOpt: o === opt, optPort: safe(get(o, 'port')) })
        }
    }
    else if (cfg.onClientChange === 'throw') {
        opt.onClientChange = function(clients) {
            lastClients = clients
            emit({ ev: 'clients', n: clients.length })
            throw new Error(leakText('onClientChange'))
        }
    }
    else if (cfg.onClientChange === 'reject') {
        opt.onClientChange = function(clients) {
            lastClients = clients
            emit({ ev: 'clients', n: clients.length })
            return Promise.reject(new Error(leakText('onClientChange')))
        }
    }
    else if (cfg.onClientChange === 'mutate') {
        opt.onClientChange = function(clients) {
            emit({ ev: 'clients', n: clients.length })
            clients.length = 0
        }
    }
    for (let k of Object.keys(cfg.opt || {})) {
        opt[k] = decode(cfg.opt[k])
    }
    if (cfg.optNoKeys) {
        for (let k of cfg.optNoKeys) {
            delete opt[k]
        }
    }


    if (cfg.freeze) {
        Object.freeze(opt)
    }


    let Server = (await import(pathToFileURL(cfg.src).href)).default
    let keysBefore = Object.keys(opt).join(',')
    let me = { cfg, emit, server: null, close: null, holds: [] }
    let r = null
    building = me
    try {
        r = new Server(cfg.rawOpt === undefined ? opt : decode(cfg.rawOpt))
    }
    catch (err) {
        emit({ ev: 'ctor', ok: false, sync: true, message: String(err && err.message), code: safe(err && err.code) })
        return me
    }
    finally {
        building = null
    }

    //等候建構之回傳值: 舊版回傳者不是Promise, 其port與close為undefined
    let pm = r instanceof Promise
    try {
        let s = await r
        me.close = s.close
        emit({ ev: 'ctor', ok: true, pm, port: safe(s.port), keys: Object.keys(s).sort(), optPort: safe(opt.port), sameKeys: Object.keys(opt).join(',') === keysBefore })
    }
    catch (err) {
        emit({ ev: 'ctor', ok: false, pm, sync: false, message: String(err && err.message), code: safe(err && err.code) })
    }
    return me
}


//servers, 本行程內之各伺服器, key為id(非pool者為空字串)
let servers = new Map()
function boot(id, cfg) {
    servers.set(id, build(cfg, function(o) {
        emitLine(cfg0.pool ? Object.assign({}, o, { id }) : o)
    }))
}


//run, 執行一個指令
async function run(c) {
    if (c.cmd === 'boot') {
        boot(c.id, c.cfg)
        return
    }
    let { emit, server, close, holds } = await servers.get(c.id)
    if (c.cmd === 'sync') {
        emit({ ev: 'sync', n: c.n })
    }
    else if (c.cmd === 'emitError') {
        server.emit('error', new Error(leakText('server')))
    }
    else if (c.cmd === 'close') {
        if (typeof close !== 'function') {
            emit({ ev: 'closed', ms: -1, same: false, again: false, value: 'no close' }) //舊版無close: 只使該案失敗, 不使共用之子行程結束
            return
        }
        if (c.ticks !== undefined) {
            for (let release of holds) {
                release()
            }
            for (let i = 0; i < c.ticks; i++) {
                await null //只隔微任務, 不經事件迴圈: 其間送出之資料不可能已送完
            }
            server.getConnections(function(err, n) { //連線數取自呼叫當下
                emit({ ev: 'closing', n: err ? -1 : n })
            })
        }
        let t0 = Date.now()
        let p = close()
        let same = p === close()
        let v = await p
        emit({ ev: 'closed', ms: Date.now() - t0, same, again: close() === p, value: safe(v) })
        if (c.release) {
            process.stdin.destroy() //放開stdin, 使行程於無其他工作時自行結束
        }
    }
}


process.stdin.setEncoding('utf8')
let pending = ''
process.stdin.on('data', function(d) {
    let lines = (pending + d).split('\n')
    pending = lines.pop()
    for (let line of lines) {
        if (line === 'quit') {
            process.exit(0)
        }
        run(JSON.parse(line))
    }
})
process.stdin.on('end', function() {
    process.exit(4) //測試行程已不在, 不留下本行程
})


if (!cfg0.pool) {
    boot('', cfg0)
}
