//子行程之進入檔(由runChild執行): 使用端之回呼拋錯, 與於回呼內關閉(以真實ws連線, 只連127.0.0.1)
//置於子行程: 回呼所拋者由本行程之uncaughtException收下並核對是否為同一個物件; 於測試行程內則被mocha判為該案失敗
//引數: [[site, act], ...]之JSON; site為回呼名稱, error另註明站點(連線、取得名單、送出); act為throw(拋錯)、close(關閉)、closeThrow(關閉後拋錯)
//各案同時進行: 連上並呼叫一次, 中斷連線一次, 重連後再呼叫一次; 於回呼內關閉者只做到該處, 其後再觀察1.3秒(逾過1秒之重連間隔)
//回報{ rows, others }: rows依引數之次序為{ events, conns, values, surfaced, failed }, events為依序被呼叫之回呼, conns為伺服器收到之握手數, values為各次呼叫之結果或錯誤代碼, surfaced為收下之例外中與該案所拋者為同一物件者之來源, failed為未做完之原因(做完者無此鍵); others為不屬任一案之例外, 與傳回送出之回呼呼叫者之例外
import { loadClient, startFixture, closeFixtures, reply, funcsReply, wait, waitUntil, settle, WebSocket } from './comorWsTools.mjs'


let list = JSON.parse(process.argv[2])
let cases = new Map() //key為各案之路徑
let seen = []
let others = []
process.on('uncaughtException', function(err, origin) { //沒有unhandledRejection之監聽器, 故未處理之rejection亦至此, origin為unhandledRejection
    seen.push({ err, origin })
})


//send, 輸入為fail者不送出而於下一輪事件迴圈以錯誤呼叫其回呼; 該回呼不得把例外傳回ws
let origSend = WebSocket.prototype.send
WebSocket.prototype.send = function(payload, cb) {
    if (!String(payload).includes('"input":"fail"')) {
        return origSend.call(this, payload, cb)
    }
    setImmediate(function() {
        try {
            cb(new Error('write failed'))
        }
        catch (err) {
            others.push('thrown into the caller of the send callback')
            throw err
        }
    })
}


//server, 依路徑分案: 〈error 連線〉之首次握手回401, 〈error 取得名單〉之首次名單回失敗, 其餘照常; f回覆輸入加1
function server() {
    return startFixture(function(wsc, req) {
        let c = cases.get(req.url.split('?')[0])
        c.wsc = wsc
        wsc.on('message', function(m) {
            let msg = JSON.parse(m.toString())
            if (msg.func !== 'getFuncs') {
                reply(wsc, msg, { output: msg.input + 1 })
            }
            else if (c.site === 'error 取得名單' && c.conns === 1) {
                reply(wsc, msg, { output: { err: 'x' }, reject: true })
            }
            else {
                wsc.send(funcsReply(msg, ['f']))
            }
        })
    }, {
        verifyClient: function(info, cb) {
            let c = cases.get(info.req.url.split('?')[0])
            c.conns++
            let ok = c.site !== 'error 連線' || c.conns > 1
            cb(ok)
        },
    })
}


//call, 呼叫一次f, 記其結果或錯誤代碼
async function call(c, input) {
    let { value: wo } = await settle(c.pm, 8000)
    let r = await settle(wo.f(input), 5000)
    c.values.push(r.state === 'resolved' ? r.value : r.error.code)
}


//drive, 進行一案
async function drive(c, Client, base) {
    let { site, act, path, events } = c
    let name = site.split(' ')[0]
    let closing = null
    function on(k) {
        return function() {
            events.push(k)
            if (k !== name) {
                return
            }
            if (act !== 'throw') {
                closing = c.pm.close()
            }
            if (act !== 'close') {
                throw c.mark
            }
        }
    }
    function count(k) {
        return events.filter((v) => v === k).length
    }
    c.pm = new Client({ url: base + path, token: 'u', open: on('open'), close: on('close'), error: on('error'), reconn: on('reconn') })

    //首次連線
    if (site === 'error 連線' || site === 'error 取得名單') {
        await waitUntil(() => count('error') === 1, 'opt.error', 8000)
        await wait(50) //同一處若另有第二次通知, 於中斷連線之前出現
    }
    else if (site === 'open' && act !== 'throw') {
        await waitUntil(() => closing !== null, 'closed in opt.open', 8000)
    }
    else {
        await call(c, 1)
        if (site === 'error 送出') {
            await call(c, 'fail')
            await waitUntil(() => count('error') === 1, 'opt.error', 8000)
        }
    }

    //中斷一次
    if (site !== 'error 連線' && closing === null) {
        c.wsc.terminate()
    }

    if (act === 'throw') {
        await waitUntil(() => count('reconn') === 1 && events.at(-1) === 'open', 'connected again', 8000)
        await call(c, 1)
        await c.pm.close()
        return
    }
    await waitUntil(() => closing !== null, 'closed in the callback', 8000)
    await settle(closing, 5000)
    await wait(1300)
}


async function main() {
    let Client = await loadClient()
    let f = await server()
    list.forEach(function([site, act], i) {
        cases.set(`/${i}`, { site, act, path: `/${i}`, events: [], conns: 0, values: [], mark: new Error(`from the callback ${i}`) })
    })
    let items = [...cases.values()]
    await Promise.all(items.map(async function(c) {
        try {
            await drive(c, Client, f.url)
        }
        catch (err) {
            c.failed = err.message
        }
        c.events = c.events.slice()
    }))
    await wait(50) //例外於下一輪事件迴圈才拋出
    let rows = items.map(function(c) {
        let r = { events: c.events, conns: c.conns, values: c.values, surfaced: seen.filter((v) => v.err === c.mark).map((v) => v.origin) }
        return c.failed === undefined ? r : { ...r, failed: c.failed }
    })
    others.push(...seen.filter((v) => !items.some((c) => c.mark === v.err)).map((v) => `${v.origin}: ${String(v.err)}`))
    await closeFixtures()
    process.send({ rows, others })
}
main()
