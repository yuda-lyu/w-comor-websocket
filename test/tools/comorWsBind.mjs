//測試輔助: 以指定之函數名單建立使用端(下層換為替身, 不占用埠), 並於子行程比對綁定前後之內建物件
//本檔兼作子行程之進入檔(由bindInChild起): 比對內建物件者置於子行程, 使內建物件即使有變亦不影響測試行程
import toPath from 'lodash-es/toPath.js'
import { makeMirror, runChild, settle } from './comorWsTools.mjs'


//getOwn, 依函數名稱之路徑逐段取值, 只走自有屬性, 走不到者回undefined
function getOwn(o, name) {
    return toPath(name).reduce(function(v, k) {
        return v !== undefined && v !== null && Object.hasOwn(v, k) ? v[k] : undefined
    }, o)
}


//bindNames, 以名單建立一個使用端, 取得操作物件後執行check({ wo, called, errs })並關閉之; Client為makeMirror所得之使用端副本, called為對端收到之函數名稱(不含getFuncs), errs為opt.error收到者
export async function bindNames(Client, names, check) {
    let called = []
    let errs = []
    globalThis.__cwStubPlan = { calls: 0, kinds: ['names'], funcs: names, called }
    let pm = new Client({
        url: 'ws://127.0.0.1:1',
        token: 'u',
        error: function(err) {
            errs.push(err)
        },
    })
    try {
        let st = await settle(pm, 10000)
        return await check({ wo: st.value, called, errs })
    }
    finally {
        await pm.close()
    }
}


//runNames, 逐一呼叫各名稱所在處之函數, 回傳各名稱實際執行之伺服端函數(null為該處沒有本套件所綁之函數)
export async function runNames(wo, names) {
    let rs = []
    for (let name of names) {
        let f = getOwn(wo, name)
        rs.push(typeof f === 'function' ? await f(1) : null)
    }
    return rs
}


//snap, 自三個內建原型起可取得之全部物件與函數(含各原型上之函數與其建構函數), 逐一記其自有鍵(含不可列舉者與Symbol)之描述
function snap() {
    let m = new Map()
    let todo = [['Object.prototype', Object.prototype], ['Function.prototype', Function.prototype], ['Array.prototype', Array.prototype]]
    while (todo.length > 0) {
        let [name, o] = todo.shift()
        if (m.has(o)) {
            continue
        }
        let ds = new Map(Reflect.ownKeys(o).map((k) => [k, Object.getOwnPropertyDescriptor(o, k)]))
        m.set(o, { name, ds })
        for (let [k, d] of ds) {
            for (let v of [d.value, d.get, d.set]) {
                if (v !== null && (typeof v === 'object' || typeof v === 'function')) {
                    todo.push([`${name}.${String(k)}`, v])
                }
            }
        }
    }
    return m
}


//restore, 比對快照後之改動並還原, 回傳有改動之位置
function restore(m) {
    let rs = []
    for (let [o, { name, ds }] of m) {
        for (let k of Reflect.ownKeys(o)) {
            if (!ds.has(k)) {
                rs.push(`${name}.${String(k)} added`)
                Reflect.deleteProperty(o, k)
            }
        }
        for (let [k, d] of ds) {
            let n = Object.getOwnPropertyDescriptor(o, k)
            if (n === undefined || Object.keys(d).some((p) => !Object.is(d[p], n[p]))) {
                rs.push(`${name}.${String(k)} changed`)
                Object.defineProperty(o, k, d)
            }
        }
    }
    return rs
}


//probe, 以刻意之改動驗證比對本身: 內建函數上不可列舉之鍵、Symbol鍵、換掉內建函數, 皆須看得到且可還原
function probe() {
    let m = snap()
    Object.defineProperty(Array.prototype.push, 'k1', { value: 1, configurable: true })
    Object.prototype.toString[Symbol('k2')] = 1
    let fp = Function.prototype
    fp.bind = fp.apply
    return { seen: restore(m), left: restore(m) }
}


//bindInChild, 於子行程以各名單建立使用端並比對內建物件, 回傳{ probe, rows }: probe為比對本身之自驗, rows為各名單之{ names, runs, changed }
export function bindInChild(lists) {
    return runChild('comorWsBind.mjs', ['bindAll', JSON.stringify(lists)])
}


//bindAll, 子行程: 逐一以名單建立使用端, 記各名稱被呼叫時實際執行之函數與綁定前後內建物件之改動
async function bindAll(lists) {
    let mirror = await makeMirror('c4-bind-child')
    try {
        let rows = []
        for (let names of lists) {
            let m = snap()
            rows.push(await bindNames(mirror.Client, names, async function({ wo }) {
                let changed = restore(m)
                return { names, runs: await runNames(wo, names), changed }
            }))
        }
        return { probe: probe(), rows }
    }
    finally {
        mirror.remove()
    }
}


if (process.argv[2] === 'bindAll') {
    bindAll(JSON.parse(process.argv[3])).then(function(r) {
        process.send(r)
    })
}
