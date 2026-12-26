import packReply from './packReply.mjs'


//packResult, 組出一則回覆之JSON, 永不拋錯: 函數正常完成而回傳undefined者, 回覆不含output, 使用者端以undefined落定; 其餘由packReply組出
//只用於以缺output表示undefined之套件(w-comor-websocket與w-comor-hapi)
function packResult(_id, rep) {
    if (rep.reject !== true && rep.output === undefined) {
        try {
            return JSON.stringify({ _id })
        }
        catch (err) {
            //_id本身無法再序列化, 由packReply以不帶_id之固定訊息失敗
        }
    }
    return packReply(_id, rep)
}


export default packResult
