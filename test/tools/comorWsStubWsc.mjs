//替身下層(w-websocket-client之建構子): 依globalThis.__cwStubPlan逐次回傳假連線或error物件, 供公開API無法觸發之情境使用(首次建構取得連線物件之後, 重連時再遇error物件; 公開API之url於建立時讀一次, 重連時不會改變)
//__cwStubPlan為{ calls, kinds }: calls為已被呼叫之次數, kinds[n]為第n次呼叫(0起, 超出者取最後一項)之行為:
//  'connect': 下一輪事件迴圈open, 回覆getFuncs(使主Promise落定), 約50毫秒後close
//  'refuse': 下一輪事件迴圈未open即close(連線失敗)
//  'error': 同步回傳error物件(同下層無法建立連線時之回傳)
//  'throw': 建構時同步拋錯(拋出之訊息含SECRET-THROWN-3392, 供斷言不被回顯; 真正之下層只對無效token拋錯, 而本套件已於讀取時拒收, 公開API無法觸發)
//本檔由測試複製到test/_tmp/之使用端副本旁(副本把下層之匯入來源換為本檔, 以此替代真正之下層), 不被其他測試載入
export default function StubWsc(opt) {
    let plan = globalThis.__cwStubPlan
    let n = plan.calls
    plan.calls++
    let kind = plan.kinds[Math.min(n, plan.kinds.length - 1)]
    if (kind === 'throw') {
        throw new Error('SECRET-THROWN-3392')
    }
    if (kind === 'error') {
        return { error: 'can not new MixWS' }
    }
    let ws = {
        OPEN: 1,
        readyState: 0,
        send: function(payload) {
            let msg = JSON.parse(payload)
            if (msg.func === 'getFuncs') {
                setImmediate(function() {
                    opt.message(JSON.stringify({ token: msg.token, _id: msg._id, func: msg.func, output: { sys: 'sys', funcs: ['f'] } }))
                })
            }
        },
    }
    setImmediate(function() {
        if (kind === 'connect') {
            ws.readyState = 1
            opt.open()
            setTimeout(function() {
                ws.readyState = 3
                opt.close(1006, '')
            }, 50)
        }
        else {
            ws.readyState = 3
            opt.close(1006, '')
        }
    })
    return ws
}
