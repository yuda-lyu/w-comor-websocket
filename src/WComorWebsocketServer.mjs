import http from 'http'
import WebSocket, { WebSocketServer } from 'ws'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import genPm from 'wsemi/src/genPm.mjs'
import isestr from 'wsemi/src/isestr.mjs'
import { SERVER_OPT_KEYS, MSG_TOO_MANY, readServerOpt, createServerKit, genClose } from 'w-comor-core/src/WComorCore.mjs'


//keysOpt, 全部選項名, opt.debug為true時其餘之鍵另行提示
let keysOpt = [...SERVER_OPT_KEYS, 'port', 'host']


//CLOSE_WAIT_MS, 關閉伺服器時等待各連線完成關閉之時限(毫秒), 逾時強制中斷
let CLOSE_WAIT_MS = 2000


/**
 * 建立WebSocket伺服器
 *
 * 回傳Promise，開始監聽後resolve為{ port, close }；opt無效與啟動失敗(埠被占用、位址不可用等)皆以reject回應(不同步拋錯)，使用方須await或.catch，未接住者會成為未處理之rejection而使行程結束
 *
 * 給定opt於建立時讀取一次且不寫回；未給(undefined與null)取各鍵預設，給了而非一般物件者拒絕。各鍵之處置: port、host、authenticate、filterFuncs、getUserIdByToken給了而無效者拒絕啟動(不取預設，避免靜默放行、改綁他埠或監聽全部介面)，funcs無法讀取者亦拒絕，其餘各鍵無效者取預設
 *
 * 使用者端傳來之訊息須為JSON物件，非物件者(如null、數字、字串、陣列)與無法解析者不處理；不合規之框、超過接收上限之訊息，僅該連線被關閉，伺服器與其他連線不受影響。非升級之HTTP請求回426並隨即關閉該連線，不收其本體(本體未送完者可能得到連線重設而收不到426)；CONNECT除外，Node.js於沒有connect監聽時直接關閉連線。元素數(字串以外之「{」「[」「,」之個數)超過opt.maxNodes之訊息不解析、不驗證、不執行，以固定訊息回覆該次呼叫並留一筆紀錄，連線與其他呼叫不受影響，看不出是哪一次呼叫者不回覆。每次請求之順序為：驗證、取得該token可用之函數名單、判定函數名稱、取得呼叫者(有opt.getUserIdByToken者)、執行。函數名稱須為字串且同時為opt.funcs自有之函數與該token可用者；函數reject或拋錯時，以wsemi cvErr之結果{ err, name?, code? }回覆：err恆為非空字串(取不到訊息者為'unknown error'，函數值為'[Function]'而不輸出原始碼)，name與code只在被拒絕之值為錯誤(含他realm者)且有效時才有
 *
 * 回覆只含_id、output與reject，不含請求之token、func、input與其他鍵。凡函數沒有正常完成者，回覆一律帶reject旗標，使用者端之該次呼叫以該錯誤reject；伺服器自身產生之錯誤訊息只有下列六則固定詞彙，不含使用者端傳入之token與函數名稱，亦不含原生錯誤訊息：
 * 'can not authenticate token': 驗證不通過；
 * 'can not find function': 找不到函數，或該token不可用；
 * 'can not filter functions': 取得該token可用之函數名單失敗(opt.filterFuncs拋錯、reject、逾時或回傳非陣列)；
 * 'can not identify user': 取不到呼叫者(opt.getUserIdByToken拋錯、reject、逾時或結果不是非空字串)，函數不執行；
 * 'too many elements in message': 元素數超過opt.maxNodes；
 * 'can not serialize output': 函數回傳值無法序列化(BigInt、循環參照、toJSON拋錯)，或經序列化後消失(函數、Symbol、toJSON回傳undefined者)。
 * 函數回傳undefined者回覆不含output，使用者端以undefined落定；函數正常回傳之{ err: … }屬結果，不帶reject旗標
 *
 * 函數拒絕之值經cvErr遮蔽憑證(如網址之帳密、password=與token=後之值)且不附stack後才回覆，其餘訊息原樣轉出，函數自身之訊息由函數作者負責
 *
 * 執行期失敗之回報：皆不拋出(不成為unhandled rejection、不使行程結束，亦不影響其他連線與請求)，改交opt.funLog(msg, { fn, reason, errType, errCode? }, err)回報，未給函數則用console.warn(msg, { fn, reason, errType, errCode? })。msg為固定詞彙，如'[w-comor-websocket WComorWebsocketServer] authenticate (timeout) failed'；第1、2引數只含錯誤之類別與代碼，不含錯誤訊息、stack與請求內容；第3引數err為遮蔽憑證後之錯誤，含錯誤訊息文字。「(timeout)」只用於逾opt.checkTimeoutMs者。reason為'authenticate'、'filterFuncs'、'getUserIdByToken'、'onClientChange'、'send'(回覆送出失敗)、'server'(啟動後伺服器自身之錯誤)、'execFunction'(處理請求時未料之錯誤，與元素數超過上限)
 *
 * 啟動時之提示：未給opt.authenticate者照舊放行(reason為'noAuthenticate')，opt.funcs含保留名稱getFuncs者略過該函數(reason為'reservedName')，兩者皆於開始監聽前固定提示一次，不受opt.debug影響
 *
 * @param {Object} [opt={}] 輸入設定參數物件，未給(undefined與null)取各鍵預設，給了而非一般物件(陣列、函數、類別實例等)或無法讀取者拒絕invalid opt: must be a readable object
 * @param {Integer} [opt.port=8080] 輸入WebSocket伺服器所在port，須為0~65535之整數(字串型整數亦可)，0為由作業系統配一個空閒埠(實際埠取自回傳之port)，未給取8080，給了而無效者(如-1、70000、Infinity、'0x10'、1.5)拒絕invalid opt.port: must be an integer from 0 to 65535而不取預設；不寫回opt
 * @param {String} [opt.host] 輸入監聽位址(主機名稱或IP)，須為非空字串，未給(undefined與null)則監聽全部網路介面，只供本機使用者應給'127.0.0.1'，給了而無效者拒絕invalid opt.host: must be a non-empty string，不改為監聽全部介面
 * @param {Function} [opt.authenticate] 輸入使用者身份認證函數，傳入使用者端連線之token參數(握手時為網址參數經解碼者，每則訊息為其帶之token)，等候後恰為true才通過，直接回傳與Promise相同；其他任何值(如1、'true'、使用者物件)、拋錯、reject與逾時一律不通過。要表達不通過請回false，拋錯與reject代表檢查本身失敗，與回傳非布林值者皆會留一筆紀錄。未給(undefined與null)則不驗證(全部通過)並於啟動時提示，給了而非函數者拒絕invalid opt.authenticate: must be a function(不改為不驗證)
 * @param {Function} [opt.filterFuncs] 輸入依token過濾可用函數名稱之函數，傳入(token, funcs)，funcs為全部函數名稱之複本，回傳(或以Promise resolve)該token可用之函數名稱陣列；宜逐一列出可用之名稱，日後新增之函數未列入前即不開放。每次呼叫皆依該呼叫之token計算，過濾結果只對該token有效，且呼叫函數時亦以該結果驗證；拋錯、reject、逾時或回傳非陣列時，該次呼叫以'can not filter functions'拒絕，原因只留於伺服器端。它限制的是能呼叫哪些函數，不是能動哪些資料。未給(undefined與null)則全部函數開放給任何通過驗證者，給了而非函數者拒絕invalid opt.filterFuncs: must be a function(不改為全部可用)
 * @param {Function} [opt.getUserIdByToken] 輸入由token取得使用者識別碼之函數，傳入(token)，回傳非空字串或其Promise；於opt.authenticate與opt.filterFuncs通過之後、執行函數之前，每次呼叫各執行一次，不快取，取得函數名單時不執行。取得者函數以第2引數{ userId }收到，每次為新物件，不含token，使用者端於input自報者不影響之；結果不是非空字串、拋錯、reject或逾時者，函數不執行，該次呼叫以'can not identify user'拒絕並留一筆紀錄，原因只留於伺服器端。本項只回答「是誰」，能動哪些資料仍由各函數自行判定。未給opt.authenticate者亦可使用(未設驗證之提示照常)。未給(undefined與null)則函數只收到input，給了而非函數者拒絕invalid opt.getUserIdByToken: must be a function
 * @param {Integer} [opt.checkTimeoutMs=10000] 輸入opt.authenticate、opt.filterFuncs與opt.getUserIdByToken每次執行之時限(毫秒，各別計時)，須為1~2147483647之整數(字串型整數亦可)，未給或給了而無效者取預設10000，逾時視為該次檢查失敗。同步函數執行中無法中斷，時限對其無效；逾時之非同步函數仍在背景跑完，其結果捨棄。opt.funcs之函數不設時限
 * @param {Object} [opt.funcs={}] 輸入伺服器端供使用者端呼叫之函數物件，須為一般物件(含模組命名空間；類別實例、繼承自他物件者等視為未給)，各key為函數名稱(只取自有之key)，對應value為函數本體(非函數者略過)，無法讀取者(讀取opt.funcs或其成員即拋錯、已撤銷之Proxy)拒絕invalid opt.funcs: must be a readable object。名稱getFuncs為保留名稱(使用者端以此取得函數名單)，不列入名單，有此函數者於啟動時提示一次，不受opt.debug影響，其餘函數照常；名單與各函數於建立時取一次，其後增加、刪除或改寫opt.funcs之成員者不影響本服務，函數內之this為所給之opt.funcs。名稱為空字串者不列入；名稱為then或toJSON者(含["then"]、["toJSON"]等同一路徑之寫法)使用者端不提供(then.x、toJSON.x、a.then、a.toJSON不受限)，使用者端另略過之名稱見WComorWebsocketClient。各函數之輸入需為單一物件，而各函數回傳皆為Promise，可通過resolve與reject回傳結果，預設{}。函數收到input，有opt.getUserIdByToken者另收到第2引數{ userId }；input內自報之身分不可當成授權依據，要知道呼叫者是誰須給opt.getUserIdByToken
 * @param {Function} [opt.onClientChange] 輸入使用者端連線數變更時之回呼函數，傳入(clients, opt)，clients為當下連線之複本陣列，opt為呼叫端所給之原物件(port給0時opt.port仍為0，實際埠取自回傳之port)，其拋錯或回傳被拒絕之Promise時不影響連線與請求，改交funLog回報(reason為'onClientChange')
 * @param {Integer} [opt.maxMessageBytes=104857600] 輸入單則訊息之接收上限(位元組)，壓縮前與壓縮後之大小皆不得超過，傳給ws之maxPayload，須為1~2147483647之整數(字串型整數亦可)，未給或給了而無效者取預設104857600(與ws之預設相同)；超過者該連線被關閉(碼1009)。對外服務宜依實際需要調小
 * @param {Integer} [opt.maxNodes=5000000] 輸入單則訊息之元素數上限，元素數為字串以外之「{」「[」「,」之個數(呼叫本身占4個)，須為正整數(字串型整數亦可)，未給或給了而無效者取預設5000000；超過時之處置見上
 * @param {Boolean} [opt.debug=false] 輸入是否於opt出現非預期輸入(含未宣告之鍵)時輸出警告，debug、funLog、logDetail三鍵本身無效者除外(取預設而不警告)，每個行程對同一選項各一次，須恰為true才生效，預設false
 * @param {Function} [opt.funLog] 輸入提示、警告與執行期失敗之輸出函數，執行期失敗與提示之格式見上；opt無效鍵之警告為(msg, { fn, reason, key })，兩種格式並存。其拋錯與回傳之rejection皆忽略，未給或非函數則用console.warn。opt無效之警告須opt.debug為true才輸出，其餘不受opt.debug影響
 * @param {Boolean} [opt.logDetail=false] 輸入未給opt.funLog時是否改以錯誤本身(遮蔽憑證後，含錯誤訊息)作為console.warn之第2引數，供除錯用，須恰為true才生效，預設false
 * @returns {Promise} 回傳Promise，開始監聽後resolve為{ port, close }：port為實際監聽之埠；close為關閉伺服器之函數，無輸入，回傳Promise，關閉全部連線、釋放埠且opt.onClientChange皆已呼叫後resolve，重複呼叫(含於opt.onClientChange內呼叫者)回同一個Promise，關閉動作恰一次。關閉時各連線以碼1001關閉，至多等2秒，仍未關閉者強制中斷；尚在驗證之握手直接中斷；尚未落定之opt.authenticate、opt.filterFuncs與opt.getUserIdByToken，其時限計時器不取消，行程至多再存活opt.checkTimeoutMs；執行中之函數不中斷，但結果不再送出；開始關閉時已在等候此三者之請求，通過後仍會執行該函數，結果不送出；opt.onClientChange照常隨各連線關閉而呼叫。使用者端會自行重連，直到其close被呼叫
 * @example
 *
 * import WComorWebsocketServer from 'w-comor-websocket/dist/w-comor-websocket-server.umd.js'
 *
 * function random(min, max) {
 *     return Math.floor(Math.random() * max) + min
 * }
 *
 * let opt = {
 *     port: 8080,
 *     authenticate: async (token) => {
 *         //恰為true才通過，其餘一律拒絕
 *         return ['token-of-user', 'token-of-admin'].includes(token)
 *     },
 *     filterFuncs: async (token, funcs) => {
 *         //逐一列出各使用者可呼叫之函數，未列者(含日後新增之函數)不開放
 *         let allow = ['group.plus', 'group.div', 'add', 'minu']
 *         if (token === 'token-of-admin') {
 *             allow = [...allow, 'reset']
 *         }
 *         return funcs.filter((v) => allow.includes(v))
 *     },
 *     onClientChange: function(clients, opt) {
 *         console.log(`Server[port:${opt.port}] now clients: ${clients.length}`)
 *     },
 *     funcs: {
 *         'group.plus': function({ p1, p2 }) {
 *             return new Promise(function(resolve, reject) {
 *                 setTimeout(function() {
 *                     resolve(p1 * p2)
 *                 }, random(100, 3000))
 *             })
 *         },
 *         'group.div': function({ p1, p2 }) {
 *             return new Promise(function(resolve, reject) {
 *                 setTimeout(function() {
 *                     resolve(p1 / p2)
 *                 }, random(100, 3000))
 *             })
 *         },
 *         'add': function({ p1, p2 }) {
 *             return new Promise(function(resolve, reject) {
 *                 setTimeout(function() {
 *                     resolve(p1 + p2)
 *                 }, random(100, 3000))
 *             })
 *         },
 *         'reset': function({ p1, p2 }) {
 *             return new Promise(function(resolve, reject) {
 *                 setTimeout(function() {
 *                     resolve(p1 + p2)
 *                 }, random(100, 3000))
 *             })
 *         },
 *         'minu': function({ p1, p2 }) {
 *             return new Promise(function(resolve, reject) {
 *                 setTimeout(function() {
 *                     resolve(p1 - p2)
 *                 }, random(100, 3000))
 *             })
 *         },
 *     },
 * }
 *
 * new WComorWebsocketServer(opt)
 *     .then(function(srv) {
 *         console.log('listening on', srv.port)
 *         //srv.close()可關閉伺服器
 *     })
 *     .catch(function(err) {
 *         console.log(err)
 *     })
 *
 */
function WComorWebsocketServer(opt) {
    return createServer(opt)
}


//createServer, 建立伺服器, 為async函數故opt無效之拋錯一律成為回傳Promise之reject(不同步拋錯)
async function createServer(opt) {


    //tag, 警告與回報訊息之前綴
    let tag = 'w-comor-websocket WComorWebsocketServer'


    //rd, opt於建立時讀取一次, 不寫回呼叫端之opt; 未給(undefined、null, rd.opt為'absent')取各鍵預設, 給了而非一般物件或無法讀取者由下方port之嚴格讀取拋錯invalid opt: must be a readable object
    let rd = getOptReader(tag, opt, { known: keysOpt })


    //port, 給了而無效者拋錯, 不取預設; 0為由作業系統配一個空閒埠
    let port = rd.strictInt('port', 8080, { use: 'listenPort' }, 'an integer from 0 to 65535')


    //host, 與存取範圍有關, 給了而無效者拋錯, 不改為監聽全部介面
    let host = rd.strict('host', null, isestr, 'a non-empty string')


    //so, 各傳輸共用之選項
    let so = readServerOpt(rd, { maxMessageBytes: 104857600 })


    //kit, 驗證、過濾、執行與回覆; notices於全部選項檢查通過之後、開始監聽之前呼叫
    let kit = createServerKit({ tag, opt, ...so })
    let { report } = kit
    kit.notices()


    //getTokenFromUrl, 取握手請求之路徑內第一個?之後至#為止之token參數並解碼(使用者端以encodeURIComponent帶入), 沒有者為空字串; 不以URL解析, 否則以//起首之路徑會被當成主機; 字面之+視為+(不當成空白), 與舊版使用者端之未編碼token相容
    function getTokenFromUrl(reqUrl) {
        let m = /\?[^#]*/.exec(reqUrl)
        let q = m === null ? '' : m[0].replace(/\+/g, '%2B') //起首之?由URLSearchParams去掉
        let t = new URLSearchParams(q).get('token')
        return t === null ? '' : t
    }


    //closing, 伺服器是否已開始關閉
    let closing = false


    //verifying, 尚在驗證之握手之socket(已提出升級之socket不在http伺服器closeAllConnections之範圍, 關閉伺服器時須自行結束)
    let verifying = new Set()


    //serverSettings
    let serverSettings = {
        maxPayload: so.maxMessageBytes,
        verifyClient: function(info, done) {

            //token
            let token = getTokenFromUrl(info.req.url)

            //verifying
            let socket = info.req.socket
            function release() {
                socket.off('close', release)
                verifying.delete(socket)
            }
            verifying.add(socket)
            socket.on('close', release)

            //r, verify永不拒絕
            kit.verify(token)
                .then(function(r) {
                    release()

                    //check, 驗證期間伺服器已開始關閉
                    if (closing) {
                        done(false, 503)
                        return
                    }

                    //callback
                    done(r === 'pass')

                })

        },
        perMessageDeflate: {
            zlibDeflateOptions: {
                // See zlib defaults.
                chunkSize: 1024,
                memLevel: 7,
                level: 3
            },
            zlibInflateOptions: {
                chunkSize: 10 * 1024
            },
            // Other options settable:
            clientNoContextTakeover: true, // Defaults to negotiated value.
            serverNoContextTakeover: true, // Defaults to negotiated value.
            serverMaxWindowBits: 10, // Defaults to negotiated value.
            // Below options specified as default values.
            concurrencyLimit: 10, // Limits zlib concurrency for perf.
            threshold: 1024 // Size (in bytes) below which messages
            // should not be compressed if context takeover is disabled.
        },
    }


    //server, 非升級之請求回426並關閉該連線, 不收其本體(此時未經任何驗證)
    let server = http.createServer(function(req, res) {
        let body = http.STATUS_CODES[426]
        res.writeHead(426, { 'Content-Length': body.length, 'Content-Type': 'text/plain', 'Connection': 'close' })
        res.end(body)
    })


    //wss
    let wss = new WebSocketServer({ ...serverSettings, server })


    //pmListen, 開始監聽即resolve, 監聽失敗以原錯誤reject
    let pmListen = genPm()
    let started = false


    //error, ws會轉發伺服器自身之錯誤, 須有監聽否則成為未捕捉之例外而使行程結束; 啟動失敗(埠被占用等)交由回傳之Promise以reject回應, 啟動後之錯誤交report回報
    wss.on('error', function(err) {
        if (started) {
            report('server', 'server error', err)
            return
        }
        pmListen.reject(err)
    })


    //listening
    wss.on('listening', function() {
        started = true
        pmListen.resolve()
    })


    //connection
    let clients = []


    wss.on('connection', function(wsc, req) {
        //console.log('connection', wsc)
        //console.log('connection', req.connection.remoteAddress)


        //error, 該連線之錯誤(不合規之框、超過接收上限等)由ws自行關閉該連線, 須先掛上監聽否則成為未捕捉之例外而使行程結束
        wsc.on('error', function() {})


        //push
        clients.push(wsc)
        kit.changeClients(clients)


        //send, 送出已序列化之回覆, 連線已關閉者不送; 本函數永不拋錯
        function send(payload) {
            if (wsc.readyState === WebSocket.OPEN) {
                try {
                    wsc.send(payload, function(err) {
                        if (err) {
                            report('send', 'send output', err)
                        }
                    })
                }
                catch (err) {
                    report('send', 'send output', err)
                }
            }

        }


        //message
        wsc.on('message', function(message) {
            // console.log('received: %s', message)

            //check, 伺服器已開始關閉, 其後之訊息不處理
            if (closing) {
                return
            }

            //r, 請求須為JSON物件, 無法解析與非物件者不處理
            let r = null
            try {
                r = kit.parseRequest(Buffer.from(message).toString('utf8'))
            }
            catch (err) {
                return
            }

            //tooMany, 元素數超過上限者以固定訊息回覆該次呼叫
            if (r.state === 'tooMany' && r._id !== null) {
                send(kit.packReply(r._id, { output: { err: MSG_TOO_MANY }, reject: true }))
            }

            if (r.state === 'ok') {
                kit.execute(r.data)
                    .then(function(reply) {
                        send(kit.packReply(r.data._id, reply))
                    })
                    .catch(function(err) {
                        report('execFunction', 'execFunction', err)
                    })
            }

        })


        //close
        wsc.on('close', function() {

            //刪除ws
            clients = clients.filter(function(wst) {
                return wst !== wsc
            })
            kit.changeClients(clients)

        })


    })


    //close, 關閉伺服器並釋放埠, 重複呼叫(含關閉途中於opt.onClientChange內呼叫者)回同一個Promise; 執行中之函數不中斷, 惟其結果不再送出
    let close = genClose(async function() {
        closing = true

        //timer, 逾時仍未完成關閉之連線(對端不回關閉框)強制中斷
        let timer = setTimeout(function() {
            for (let wsc of wss.clients) {
                wsc.terminate()
            }
        }, CLOSE_WAIT_MS)

        //pmWss, 不再接受升級, 全部連線皆關閉(其opt.onClientChange皆已呼叫)後呼叫回呼, 再結束其餘未升級之連線(閒置之TCP連線等)
        let pmWss = genPm()
        wss.close(function() {
            clearTimeout(timer)
            server.closeAllConnections()
            pmWss.resolve()
        })

        //pmServer, 不再接受新連線並釋放埠, 全部連線結束後呼叫回呼
        let pmServer = genPm()
        server.close(function() {
            pmServer.resolve()
        })

        //結束尚在驗證之握手
        for (let socket of verifying) {
            socket.destroy()
        }

        //關閉各連線
        for (let wsc of wss.clients) {
            wsc.close(1001)
        }

        //兩者先後不定(socket先結束而連線之close事件後到), 皆完成才落定
        await Promise.all([pmWss, pmServer])
    })


    //listen, 未給host者只給port(監聽全部介面)
    if (host === null) {
        server.listen(port)
    }
    else {
        server.listen(port, host)
    }
    await pmListen


    //portReal, 實際監聽之埠(port為0時由作業系統配發)
    let portReal = server.address().port


    //show, IPv6位址加方括號
    let show = host === null ? 'localhost' : host
    if (show.includes(':')) {
        show = `[${show}]`
    }
    console.log(`Server running at: ws://${show}:${portReal}`)


    return { port: portReal, close }
}


export default WComorWebsocketServer
