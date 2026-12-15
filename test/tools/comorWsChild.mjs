//測試用子行程: 起本套件伺服器(受測原始碼路徑與設定經環境變數CW_CFG傳入), 事件以單行JSON({"ev":...})輸出至stdout, stdin收到quit即以離開碼0結束
//刻意不安裝unhandledRejection與uncaughtException處理器: 遠端輸入使行程結束時, 離開碼即為證據
import net from 'net'
import { pathToFileURL } from 'url'
import { WebSocketServer } from 'ws'


let cfg = JSON.parse(process.env.CW_CFG)


function emit(o) {
    process.stdout.write(JSON.stringify(o) + '\n')
}


//safe, 事件內之值轉為可輸出者
function safe(v) {
    return v === undefined ? '__undefined__' : v
}


//decode, 設定值之特殊值
function decode(v) {
    if (v !== null && typeof v === 'object' && !Array.isArray(v) && typeof v.$ref === 'string') {
        if (v.$ref === 'undefined') {
            return undefined
        }
        if (v.$ref === 'NaN') {
            return NaN
        }
        if (v.$ref === 'Infinity') {
            return Infinity
        }
        if (v.$ref === '-Infinity') {
            return -Infinity
        }
        if (v.$ref === 'instance') {
            return new (class Foo {})()
        }
        if (v.$ref === 'fn') {
            return function() {}
        }
    }
    return v
}


//forcePort, 把listen之埠改為本機測試埠(測試不綁8080等預設埠), 並記錄伺服器要求之埠
if (cfg.forcePort) {
    let orig = net.Server.prototype.listen
    net.Server.prototype.listen = function(...args) {
        emit({ ev: 'listen', port: safe(args[0]) })
        this.once('listening', function() {
            emit({ ev: 'listening' })
        })
        args[0] = cfg.forcePort
        args[1] = '127.0.0.1'
        return orig.apply(this, args)
    }
}


//upgrade, 記錄每次握手時伺服器採用之maxPayload(驗證opt.maxMessageBytes是否傳給ws)
let origUpgrade = WebSocketServer.prototype.handleUpgrade
WebSocketServer.prototype.handleUpgrade = function(...args) {
    emit({ ev: 'upgrade', maxPayload: this.options.maxPayload })
    return origUpgrade.apply(this, args)
}


//watchdog, 測試異常時自行結束
setTimeout(function() {
    process.exit(3)
}, 90000)


process.stdin.setEncoding('utf8')
process.stdin.on('data', function(d) {
    if (String(d).includes('quit')) {
        process.exit(0)
    }
})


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
else if (cfg.proto) {
    let parent = {
        inheritedFn: async function() {
            return 'inherited'
        },
    }
    funcs = Object.assign(Object.create(parent), own)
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


//authenticate, 依token決定行為; 每次呼叫皆記錄
function authenticate(t) {
    emit({ ev: 'auth', token: safe(t) })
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
async function filterFuncs(t, fs) {
    emit({ ev: 'filter', token: safe(t), n: fs.length, isArr: Array.isArray(fs) })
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


let opt = { funcs }
if (cfg.funLog === 'throw') {
    opt.funLog = function(msg, info) {
        emit({ ev: 'funLog', msg, info })
        throw new Error('funLog failed')
    }
}
else if (cfg.funLog === 'reject') {
    opt.funLog = function(msg, info) {
        emit({ ev: 'funLog', msg, info })
        return Promise.reject(new Error('funLog rejected'))
    }
}
else if (cfg.funLog !== false) {
    opt.funLog = function(msg, info) {
        emit({ ev: 'funLog', msg, info })
    }
}
if (cfg.auth !== false) {
    opt.authenticate = authenticate
}
if (cfg.filter !== false) {
    opt.filterFuncs = filterFuncs
}
if (cfg.onClientChange === 'ok' || cfg.onClientChange === undefined) {
    opt.onClientChange = function(clients) {
        lastClients = clients
        emit({ ev: 'clients', n: clients.length })
    }
}
else if (cfg.onClientChange === 'throw') {
    opt.onClientChange = function(clients) {
        emit({ ev: 'clients', n: clients.length })
        throw new Error('onClientChange failed')
    }
}
else if (cfg.onClientChange === 'reject') {
    opt.onClientChange = function(clients) {
        emit({ ev: 'clients', n: clients.length })
        return Promise.reject(new Error('onClientChange rejected'))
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
try {
    new Server(cfg.rawOpt === undefined ? opt : decode(cfg.rawOpt))
    emit({ ev: 'ctor', ok: true, optPort: safe(opt.port), sameKeys: Object.keys(opt).join(',') === keysBefore })
}
catch (err) {
    emit({ ev: 'ctor', ok: false, message: String(err && err.message) })
}
