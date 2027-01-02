# w-comor-websocket
A websocket communicator in nodejs and browser. Mapping functions from nodejs to other end points, like a simple RPC.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-comor-websocket.svg?style=flat)](https://npmjs.org/package/w-comor-websocket) 
[![license](https://img.shields.io/npm/l/w-comor-websocket.svg?style=flat)](https://npmjs.org/package/w-comor-websocket) 
[![npm download](https://img.shields.io/npm/dt/w-comor-websocket.svg)](https://npmjs.org/package/w-comor-websocket) 
[![npm download](https://img.shields.io/npm/dm/w-comor-websocket.svg)](https://npmjs.org/package/w-comor-websocket) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-comor-websocket.svg)](https://www.jsdelivr.com/package/npm/w-comor-websocket)

## 定位
以WebSocket溝通前後端並映射函數之RPC套件

## 何時用 / 不適用
- 適用:不引入socket.io、MQTT或hapi,只用WebSocket(伺服端與Node.js使用端用`ws`,瀏覽器用內建WebSocket)像呼叫本地函數一樣呼叫Node.js伺服端函數(輸入為單一物件)
- 適用:使用端以`opt.url`連到伺服端,以`opt.token`驗證身分(`authenticate`),並依token限制可呼叫之函數(`filterFuncs`,未給者全部函數開放給任何通過驗證者);伺服端函數完成、拒絕或拋錯,以及連線中斷時,該次呼叫之Promise皆會落定,回傳假值(`0`、`false`、空字串、`null`、`undefined`)亦可正確回到使用端.呼叫沒有時限:連線保持而伺服端函數一直不完成者,該次呼叫不落定,需要時限者由使用方自行加上
- 適用:要由程式停止伺服端(`srv.close()`)與使用端(`pm.close()`);未關閉之使用端於連線中斷後固定每1秒自動重連
- 適用:伺服端之埠會被不可信之使用端連到時,遠端傳來之任何訊息或不合規之框,皆不會使伺服端行程結束,僅該連線被關閉或該則訊息被忽略
- 不適用:需要TLS(wss)、連線數或連線速率限制:伺服端不提供,須置於提供這些功能之前置代理之後
- 適用:函數須知道呼叫者是誰:以`opt.getUserIdByToken`由token取得使用者識別碼,函數以第2引數`{ userId }`收到.本項只回答「是誰」,能動哪些資料仍由各函數自行判定
- 不適用:由本套件判定能動哪些資料.`opt.filterFuncs`限制的是「能呼叫哪些函數」,不是「能動哪些資料」;`input`內自報之身分不可當成授權依據
- 不適用:使用端要接收伺服端廣播,請用`w-conver-ws`

## API 一覽
<!-- wpt:api:start -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WComorWebsocketClient | opt, [opt.url], [opt.token], [opt.open], [opt.close], [opt.error], [opt.reconn], [opt.maxMessageBytes], [opt.debug], [opt.funLog] | 建立WebSocket使用者(Node.js與Browser)端物件 |
| WComorWebsocketServer | [opt], [opt.port], [opt.host], [opt.authenticate], [opt.filterFuncs], [opt.getUserIdByToken], [opt.checkTimeoutMs], [opt.funcs], [opt.onClientChange], [opt.maxMessageBytes], [opt.maxNodes], [opt.debug], [opt.funLog], [opt.logDetail] | 建立WebSocket伺服器 |

<!-- wpt:api:end -->

## Parts
`w-comor-websocket` includes 2 parts: 
* `w-comor-websocket-server`: for nodejs server
* `w-comor-websocket-client`: for nodejs and browser client

## Installation

Node.js 24 or later is required for the server and for the client in Node.js.

### Using npm(ES6 module):
```alias
npm i w-comor-websocket
```

#### Example for `w-comor-websocket-server`:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-comor-websocket/blob/master/srv.mjs)]
```alias
import WComorWebsocketServer from 'w-comor-websocket/dist/w-comor-websocket-server.umd.js'

function random(min, max) {
    return Math.floor(Math.random() * max) + min
}

let opt = {
    port: 8080,
    authenticate: async (token) => {
        //only true passes; anything else is refused
        return ['token-of-user', 'token-of-admin'].includes(token)
    },
    filterFuncs: async (token, funcs) => {
        //list the functions each user may call; anything not listed stays closed, including functions added later
        let allow = ['group.plus', 'group.div', 'add', 'minu']
        if (token === 'token-of-admin') {
            allow = [...allow, 'reset']
        }
        return funcs.filter((v) => allow.includes(v))
    },
    onClientChange: function(clients, opt) {
        console.log(`Server[port:${opt.port}] now clients: ${clients.length}`)
    },
    funcs: {
        'group.plus': function({ p1, p2 }) {
            return new Promise(function(resolve, reject) {
                setTimeout(function() {
                    resolve(p1 * p2)
                }, random(100, 3000))
            })
        },
        'group.div': function({ p1, p2 }) {
            return new Promise(function(resolve, reject) {
                setTimeout(function() {
                    resolve(p1 / p2)
                }, random(100, 3000))
            })
        },
        'add': function({ p1, p2 }) {
            return new Promise(function(resolve, reject) {
                setTimeout(function() {
                    resolve(p1 + p2)
                }, random(100, 3000))
            })
        },
        'reset': function({ p1, p2 }) {
            return new Promise(function(resolve, reject) {
                setTimeout(function() {
                    resolve(p1 + p2)
                }, random(100, 3000))
            })
        },
        'minu': function({ p1, p2 }) {
            return new Promise(function(resolve, reject) {
                setTimeout(function() {
                    resolve(p1 - p2)
                }, random(100, 3000))
            })
        },
    },
}

new WComorWebsocketServer(opt)
    .then(function(srv) {
        console.log('listening on', srv.port)
        //srv.close() stops the server
    })
    .catch(function(err) {
        //invalid opt, or the port can not be used
        console.log(err)
    })
```

#### Example for `w-comor-websocket-client`:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-comor-websocket/blob/master/scla.mjs)]
```alias
import WComorWebsocketClient from 'w-comor-websocket/dist/w-comor-websocket-client.umd.js'

//opt
let opt = {
    url: 'ws://localhost:8080',
    token: 'token-of-user',
    open: function() {
        console.log('client nodejs: open')
    },
    close: function() {
        console.log('client nodejs: close')
    },
    error: function(err) {
        console.log('client nodejs: error:', err)
    },
    reconn: function() {
        console.log('client nodejs: reconn')
    },
}

//WComorWebsocketClient, keep the returned Promise: pm.close() stops reconnecting and closes the connection
let pm = new WComorWebsocketClient(opt)
pm
    .then(function(wo) {
        console.log('client nodejs: funcs: ', wo)
        
        function core(ps) {
            wo.group.plus(ps)
                .then(function(r) {
                    console.log('client nodejs: plus(' + JSON.stringify(ps) + ')=' + r)
                })
                .catch(function(err) {
                    console.log('client nodejs: plus: catch: ', err)
                })
            wo.group.div(ps)
                .then(function(r) {
                    console.log('client nodejs: div(' + JSON.stringify(ps) + ')=' + r)
                })
                .catch(function(err) {
                    console.log('client nodejs: div: catch: ', err)
                })
            wo.add(ps)
                .then(function(r) {
                    console.log('client nodejs: add(' + JSON.stringify(ps) + ')=' + r)
                })
                .catch(function(err) {
                    console.log('client nodejs: add: catch: ', err)
                })
            wo.minu(ps)
                .then(function(r) {
                    console.log('client nodejs: minu(' + JSON.stringify(ps) + ')=' + r)
                })
                .catch(function(err) {
                    console.log('client nodejs: minu: catch: ', err)
                })
        }

        let i = 100
        setInterval(function() {
            i += 1
            core({
                p1: i,
                p2: 10,
            })
        }, 1000)

    })
    .catch(function(err) {
        console.log('client nodejs: catch', err)
    })
```

### In a browser(UMD module):

Add script for w-comor-websocket-client.
```alias
<script src="https://yuda-lyu.github.io/w-comor-websocket/dist/w-comor-websocket-client.umd.js"></script>
```

#### Example for `w-comor-websocket-client`:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-comor-websocket/blob/master/web.html)]
```alias
//opt
let opt = {
    url: 'ws://localhost:8080',
    token: 'token-of-user',
    open: function() {
        console.log('client web: open')
    },
    close: function() {
        console.log('client web: close')
    },
    error: function(err) {
        console.log('client web: error:', err)
    },
    reconn: function() {
        console.log('client web: reconn')
    },
}

//WComorWebsocketClient
let WComorWebsocketClient = window['w-comor-websocket-client']
new WComorWebsocketClient(opt)
    .then(function(wo) {
        console.log('client web: funcs: ', wo)
        
        function core(ps) {
            wo.group.plus(ps)
                .then(function(r) {
                    console.log('client web: plus(' + JSON.stringify(ps) + ')=' + r)
                })
                .catch(function(err) {
                    console.log('client web: plus: catch: ', err)
                })
            wo.group.div(ps)
                .then(function(r) {
                    console.log('client web: div(' + JSON.stringify(ps) + ')=' + r)
                })
                .catch(function(err) {
                    console.log('client web: div: catch: ', err)
                })
            wo.add(ps)
                .then(function(r) {
                    console.log('client web: add('+JSON.stringify(ps)+')='+r)
                })
                .catch(function(err) {
                    console.log('client web: add: catch: ', err)
                })
            wo.minu(ps)
                .then(function(r) {
                    console.log('client web: minu('+JSON.stringify(ps)+')='+r)
                })
                .catch(function(err) {
                    console.log('client web: minu: catch: ', err)
                })
        }

        let i = 100
        setInterval(function() {
            i += 1
            core({
                p1: i,
                p2: 10,
            })
        }, 1000)

    })
    .catch(function(err) {
        console.log('client web: catch: ', err)
    })
```

## 用法

伺服端與Node.js使用端寫在同一支程式(由`srv.mjs`與`scla.mjs`精簡而成),存成`.mjs`執行:

```alias
import WComorWebsocketServer from 'w-comor-websocket/dist/w-comor-websocket-server.umd.js'
import WComorWebsocketClient from 'w-comor-websocket/dist/w-comor-websocket-client.umd.js'

//伺服端, 只供本機使用故設host
let srv = await new WComorWebsocketServer({
    port: 8080,
    host: '127.0.0.1',
    authenticate: async (token) => token === 'token-of-user', //恰為true才通過
    funcs: {
        add: async ({ p1, p2 }) => p1 + p2,
    },
})
console.log(srv.port)
// => 8080

//使用端, 須保留建構所回傳之Promise(pmClient)才可關閉
let pmClient = new WComorWebsocketClient({ url: 'ws://127.0.0.1:8080', token: 'token-of-user' })
let wo = await pmClient

//每次呼叫皆須接住reject(被拒, 函數失敗, 斷線等)
try {
    let r = await wo.add({ p1: 1, p2: 2 })
    console.log(r)
    // => 3
}
catch (err) {
    console.log(err.code, err.message)
}

//關閉
await pmClient.close()
await srv.close()
```

- 使用端之`close()`掛在建構所回傳之Promise上,`.then()`回傳之新Promise沒有此函數,故須保留原Promise.呼叫後停止重連,不再通知`open`,`close`,`error`,`reconn`;尚未取得函數名單即關閉者,該Promise不落定.瀏覽器不能強制中斷連線,伺服端沒有回應者2秒後逕行resolve
- 伺服端之`srv.close()`關閉全部連線並釋放埠後resolve,其時`opt.onClientChange`皆已呼叫,同一埠可立即再用;執行中之函數不中斷,但結果不再送出;開始關閉時已在等候`opt.authenticate`、`opt.filterFuncs`或`opt.getUserIdByToken`之請求,通過後仍會執行該函數,結果不送出.尚在驗證之連線直接中斷.尚未落定之此三者,其時限計時器不取消,行程至多再存活`opt.checkTimeoutMs`.使用端會自行重連,直到其`close()`
- 兩者皆無輸入,重複呼叫回同一個Promise,於`opt.onClientChange`或使用端之回呼內呼叫者亦同

### 使用端尚未取得函數名單時

- 連線失敗或中斷(含伺服端拒絕握手)者每約1秒重連一次,沒有不再重連之情形,故建構所回傳之Promise不落定,至取得函數名單才完成
- 取得函數名單失敗(連上後驗證不通過,`opt.filterFuncs`失敗,回覆不是名單)者,該Promise同樣不落定,待該連線中斷而重連後才再取一次
- 失敗之原因只經`opt.error`通知.沒有可用之`opt.error`(未給或非函數)而取得函數名單失敗或連線失敗(含握手被拒)者,於`opt.debug: true`時警告一次(每個行程一次,不含原因);未給`opt.error`又未開`opt.debug`者看不出原因.已取得函數名單後之重連失敗不警告,請給`opt.error`

### 使用端之`opt.url`與接收上限

- 須為`ws://`或`wss://`起首之完整網址(協定不分大小寫,斜線恰為兩個),可含路徑與查詢,不得含片段(`#`之後有內容者;只有尾端一個`#`者視為沒有片段)
- 主機須為一個名稱或位址:只含英數,`-`,`_`,`.`,總長不逾253,各段不逾63;其他語文之名稱先轉為`xn--`形式再判斷;IPv6位址以方括號書寫,如`ws://[::1]:8080`
- 埠不可為`0`
- 頭尾空白會先去除,其餘任何一處不可含空白、控制字元(含定位與換行)或格式字元(如零寬空格),須以百分比編碼
- token與網址放在握手之請求列,編碼後連同標頭逾16 KB者由Node.js之HTTP伺服器以431拒絕而連不上:`opt.error`收到其通知,其後照常每約1秒重試
- token由本套件之使用端編碼.自寫之使用端或舊版而未編碼者,含`&`、`%`、`#`、空白或換行之token無法原樣送達,須以`encodeURIComponent`編碼後放入網址參數`token`
- `opt.maxMessageBytes`(預設104857600,1至2147483647之整數,無效者取預設):接收單則訊息之上限(位元組),壓縮前與壓縮後之大小皆不得超過.超過者該連線中斷並通知`opt.error`,等待中之呼叫以`W_COMOR_DISCONNECTED`失敗,其後照常重連.只於Node.js有作用,瀏覽器之WebSocket沒有此設定
- 不符者建構所回傳之Promise以`Error('invalid opt.url: can not create a connection')`reject,不連線亦不重試,例如範本字串忘了代入之`'ws://${host}:8080'`

### 函數名稱

- 名稱以路徑解讀(同`lodash`之`toPath`):`group.plus`於使用端為`wo.group.plus`;`a.b`與`a["b"]`指同一處,使用端只提供其一;各層皆為一般物件,`a.0`之`a`亦不是陣列
- 一個名稱可為另一名稱之前段(如`user`與`user.group`),使用端兩者皆可呼叫;結果與`opt.funcs`內之次序無關
- 下列名稱略過而無法呼叫,其餘照常可用:下層名稱與函數本身之屬性同名者(如有`user`時之`user.name`,`user.length`),任一段為`__proto__`,`constructor`或`prototype`者(整個略過,不留下空的上層)
- `getFuncs`為保留名稱(使用端以此取得函數名單):`opt.funcs`內有此名稱之函數時不列入名單,啟動時提示一次,其餘函數照常
- 函數名稱勿取為`then`或`toJSON`(含`["then"]`等同一路徑之寫法),使用端略過這兩個名稱而無法呼叫:使用端之操作物件由Promise交出,含名為`then`之函數者會被當成Promise;含名為`toJSON`之函數者,以`JSON.stringify`處理該物件即送出一次呼叫.`then.x`、`a.then`、`a.toJSON`可用

### 伺服端之選項

- `opt.authenticate`:恰為`true`才通過.要表達不通過請回`false`;拋錯與reject代表檢查本身失敗,同樣不通過並會留紀錄.回傳使用者物件表示通過者,須改為回傳`true`.未給者不驗證,啟動時提示一次
- `opt.filterFuncs`:宜逐一列出該token可用之函數.未給者,全部函數開放給任何通過驗證者
- `opt.getUserIdByToken`:傳入`(token)`,回傳非空字串或其Promise;每次呼叫於`opt.authenticate`與`opt.filterFuncs`通過之後執行一次,不快取.取得者函數以第2引數`{ userId }`收到;結果為其他值、拋錯、拒絕或逾時者,函數不執行,該次呼叫以`can not identify user`失敗.未給者函數只收到`input`.本項只回答「是誰」,能動哪些資料仍由各函數自行判定
- `opt.checkTimeoutMs`(預設10000,1至2147483647之整數,無效者取預設):上列三個函數每次執行之時限(毫秒),逾時視為該次檢查失敗.時限對同步函數無效(執行中無法中斷),其結果不論耗時多久皆採用;非同步者逾時後仍在背景跑完,其結果捨棄.`opt.funcs`之函數不設時限
- `opt.host`(預設監聽全部網路介面;給了而非非空字串者拒絕啟動):只供本機使用者應設`127.0.0.1`
- `opt.port`(預設8080):`0`為由作業系統配一個空閒埠,實際埠取自回傳之`port`;`opt.onClientChange`之第2引數為所給之原物件,其`port`仍為`0`
- `opt.maxMessageBytes`(預設104857600):單則訊息之接收上限(位元組),壓縮前與壓縮後之大小皆不得超過,對外服務建議依實際需要調小
- `opt.maxNodes`(預設5000000):單則訊息之元素數上限,元素數為字串以外之`{`、`[`、`,`之個數(呼叫本身占4個).超過者不解析、不執行,只有該次呼叫以`too many elements in message`失敗,連線與其他呼叫不受影響
- `opt.funcs`:須為一般物件,其餘(如類別實例、陣列)視為未給;無法讀取者(存取器拋錯、已撤銷之`Proxy`)拒絕啟動
- 函數名單與各函數於建立伺服端時取一次,其後增加、刪除或改寫`opt.funcs`之成員者,不影響已建立之伺服端;要更換請關閉後重新建立
- `opt.funLog`:提示與執行期失敗之輸出函數.執行期失敗之格式為`(msg, { fn, reason, errType, errCode }, err)`,前兩個引數不含錯誤訊息,`errCode`只在已知之代碼時才有,`err`為遮蔽憑證後之錯誤;啟動時之提示(`noAuthenticate`、`reservedName`)為`(msg, { fn, reason })`,沒有第3引數.未給者以`console.warn`輸出前兩個引數;此時`opt.logDetail: true`(預設`false`)改以遮蔽憑證後之錯誤作為第2引數,供除錯用
- `opt.debug: true`(使用端亦同):給了而無效因而改用預設之選項,每個行程對同一選項各警告一次;`debug`、`funLog`、`logDetail`三者本身無效者除外

### 輸入與結果之傳輸
- 輸入與結果皆依`JSON.stringify`之規則以JSON傳輸,下列之值於收到時與給出時不同:

| 給出之值 | 收到之值 |
| --- | --- |
| 物件內為`undefined`、函數、類別或`Symbol`之成員 | 沒有該鍵 |
| 陣列內之`undefined`、函數、類別或`Symbol` | `null` |
| `NaN`、`Infinity`、`-Infinity` | `null` |
| `-0` | `0` |
| `Date` | ISO 8601格式之字串;無效之日期為`null` |
| `Map`、`Set`、`RegExp`、`Error` | `{}`(內容與錯誤訊息皆不傳,請先轉為一般物件、陣列或字串) |
| 有`toJSON`之物件 | 其`toJSON`之回傳值 |

- 只有整個值無法表示者該次呼叫才失敗:值本身為函數、類別、`Symbol`或其`toJSON`回傳`undefined`,或任何一層有`BigInt`、循環參照、拋錯之`toJSON`
- 輸入無法傳輸者不送出,該次呼叫以`W_COMOR_INVALID_INPUT`失敗;結果無法傳輸者以`W_COMOR_REMOTE_ERROR`失敗,訊息為`can not serialize output`
- 輸入為`undefined`與未給者以`null`傳輸;函數回傳`undefined`者,呼叫resolve為`undefined`
- 自寫伺服端者:回覆須帶與請求相同之`_id`,其`output`為結果,沒有正常完成者另帶`reject: true`;對函數名稱`getFuncs`之回覆,其`output`須為`{ sys: 'sys', funcs: 名稱陣列 }`,其他形狀視為取得名單失敗.未經要求而送來之名單不採用

### 呼叫失敗

呼叫失敗時Promise以`Error`拒絕,依`err.code`區分:

| `err.code` | 情形 |
| --- | --- |
| `W_COMOR_REMOTE_ERROR` | 伺服端之函數沒有正常完成,`err.message`為伺服端回傳之訊息:驗證不通過(`can not authenticate token`),找不到函數或該token不可用(`can not find function`),取得名單失敗(`can not filter functions`),取不到呼叫者(`can not identify user`),元素數過多(`too many elements in message`),回傳值無法傳輸(`can not serialize output`),或函數自身拒絕或拋錯(其訊息,已遮蔽網址帳密,`password=`與`token=`後之值;`err.remoteName`與`err.remoteCode`為伺服端錯誤之名稱與代碼,有才有).使用端只綁定連線時取得之函數,故前兩者多發生於連上之後,如token失效,該token可用之函數減少,伺服端換版後少了函數 |
| `W_COMOR_INVALID_INPUT` | 輸入無法傳輸(見〈輸入與結果之傳輸〉),訊息為`can not serialize input`;或送出時下層拋錯,訊息為`can not send: <函數名稱>`.兩者皆未送出 |
| `W_COMOR_DISCONNECTED` | 已送出而等待回覆時連線中斷,送出失敗,或呼叫當下尚未連線(含中斷後重連期間,不排隊、不於重連後重送) |
| `W_COMOR_CLOSED` | 已呼叫使用端之`close()`,含關閉時正在等待回覆者 |

## Breaking changes
### 晚於1.1.80

| 項目 | 現在之行為 | 升級時須做 |
| --- | --- | --- |
| 檢查函數以`code`為`'TIMEOUT'`之錯誤拒絕者(伺服端) | 紀錄同其他之檢查失敗;「(timeout)」只用於逾`opt.checkTimeoutMs`者 | 不必做 |
| 名稱為空字串之函數(伺服端) | 不列入名單 | 改名 |

* 函數回傳`undefined`者,回覆不帶`output`,使用端得`undefined`(同前).
* 新增:`opt.getUserIdByToken`(伺服端),由token取得使用者識別碼,函數以第2引數`{ userId }`收到.本項只回答「是誰」,能動哪些資料仍由各函數自行判定.取不到者函數不執行,該次呼叫以`can not identify user`失敗.
* 新增:`opt.maxNodes`(伺服端),單則訊息之元素數上限,預設5000000,超過者只有該次呼叫以`too many elements in message`失敗,見〈伺服端之選項〉.

### 晚於1.1.79

| 項目 | 現在之行為 | 升級時須做 |
| --- | --- | --- |
| 建立伺服端後增加、刪除或改寫`opt.funcs`之成員 | 不影響已建立之伺服端:名單與各函數於建立時取一次 | 要更換者關閉後重新建立 |
| 名為`toJSON`之函數(使用端) | 略過該名稱,其餘照常可用;`a.toJSON`不受限 | 伺服端之函數改名 |
| 使用端`opt.url`內含格式字元者,如零寬空格 | 建構所回傳之Promise以`Error('invalid opt.url: can not create a connection')`reject,不連線 | 移除,或以百分比編碼 |

* 新增:使用端`opt.maxMessageBytes`(接收單則訊息之上限,只於Node.js有作用),預設與原來相同,見〈使用端之`opt.url`與接收上限〉.

### 晚於1.1.77(沒有破壞性變更)

* 新增:使用端取得函數名單失敗(含尚未取得時之連線失敗)而沒有可用之`opt.error`(未給或非函數)者,於`opt.debug: true`時以固定訊息警告一次(`opt.funLog`或`console.warn`,每個行程一次,不含原因).

### 晚於1.1.76

伺服端與使用端須同時升級(各項只影響一端者於該項註明).

| 項目 | 改前 | 改後 | 升級時須做 |
| --- | --- | --- | --- |
| 被拒之呼叫:驗證不通過,找不到函數,或該token不可用該函數 | 呼叫**resolve**為`{ err: 'can not authenticate token' }`或`{ err: 'can not find function' }` | 呼叫**reject**帶`Error`:`err.code`為`W_COMOR_REMOTE_ERROR`,`err.message`為原來之文字(不變).函數自己正常回傳之`{ err: … }`照舊resolve | 原以`let r = await wo.f(…); if (r.err) …`判斷被拒者,改以`try/catch`或`.catch`處理;未接住者成為未處理之rejection.只升級使用端而伺服端未升級者,被拒仍resolve為`{ err }`;只升級伺服端者,1.1.67以前(含)之使用端不認得此表達,仍resolve為`{ err }` |
| `new WComorWebsocketServer(opt)`之回傳 | 沒有成員之物件;`opt`無效時同步拋錯;啟動失敗(如埠被占用)不拋錯,交`opt.funLog`(`reason`為`'start'`) | Promise:開始監聽後resolve為`{ port, close }`;`opt`無效以同一訊息reject;啟動失敗以原錯誤reject(帶`code`,如`EADDRINUSE`),該失敗不另交`opt.funLog`(未給`opt.authenticate`或`opt.funcs`含`getFuncs`之提示可能已先輸出) | 須`await`或`.catch`,未接住者成為未處理之rejection |
| 伺服端`opt.authenticate`之結果 | 以Promise回傳之任何真值皆通過;直接回傳(非Promise)者一律不通過 | 恰為`true`才通過,直接回傳與Promise相同.回傳使用者物件,`1`,字串者改為**不通過** | 通過回`true`,不通過回`false`.拋錯,reject與回傳非布林值代表檢查本身失敗,同樣不通過並留一筆紀錄 |
| `opt.authenticate`與`opt.filterFuncs`之時限 | 無,未落定者使該次連線或呼叫一直等待 | 新增伺服端`opt.checkTimeoutMs`,預設10000(10秒),各別計時,逾時視為該次檢查失敗.時限對同步函數無效,其結果不論耗時多久皆採用;非同步者逾時後結果捨棄 | 檢查須超過10秒者,明給`opt.checkTimeoutMs` |
| `opt.filterFuncs`拋錯,reject,回傳非陣列 | 其錯誤文字,名稱與代碼送到使用端 | 使用端之呼叫一律以`can not filter functions`拒絕,不執行函數,原因只交伺服端之`opt.funLog` | 不在使用端讀取其原因 |
| 使用端`opt.url`給了而無效(空字串,非字串) | 改連預設之`ws://localhost:8080` | 建構所回傳之Promise以`Error('invalid opt.url: must be a non-empty string')`reject,不建立連線;未給(`undefined`,`null`)仍取預設 | 給有效之網址或不給,並接住reject |
| 使用端`opt.url`之協定不是`ws`與`wss` | `http://`與`https://`當成`ws://`與`wss://`連線;`ws+unix:`於Node.js連到本機socket | 建構所回傳之Promise以`Error('invalid opt.url: can not create a connection')`reject,不連線 | 改寫為`ws://`或`wss://` |
| 使用端`opt.url`之主機不是一個可用之名稱或位址(如範本字串忘了代入之`'ws://${host}:8080'`,以逗號列多個主機,總長逾253,某段逾63),或埠為`0` | 照樣連線,失敗後每約1秒重試,建構所回傳之Promise不落定 | 以同一錯誤reject,不連線亦不重試 | 寫一個主機與實際之埠.主機可用之字元見〈使用端之`opt.url`與接收上限〉 |
| 使用端`opt.url`於協定後之斜線不是兩個(如`ws:/host`,`ws:///host`,以反斜線書寫) | 依URL之解析規則連往其後第一段所寫之主機 | 以同一錯誤reject,不連線 | 改寫為兩個斜線 |
| 使用端`opt.url`內含空白或控制字元者,如定位、換行 | 定位與換行會被移除後連線 | 以同一錯誤reject,不連線;頭尾之空白仍先去除 | 以百分比編碼(如`%20`),並確認由設定讀到之網址沒有斷行 |
| 輸入為函數,類別,`Symbol`,或`toJSON`回傳`undefined`之物件(使用端) | 照樣送出而不含輸入,伺服端之函數以`undefined`執行 | 該次呼叫以`W_COMOR_INVALID_INPUT`,`can not serialize input`reject,不送出;`undefined`與未給輸入者仍以`null`送出 | 給JSON可傳輸之值 |
| `opt.funcs`內名為`getFuncs`之函數(伺服端) | 列入名單,但呼叫它恆得函數名單,該函數不執行 | 不列入名單,啟動時提示一次(`reason`為`'reservedName'`),其餘函數照常 | 改名 |
| 任一段為`__proto__`,`constructor`或`prototype`之名稱,如`profile.prototype`(使用端) | 不能呼叫,但操作物件多出空的`profile` | 整個略過,不多出`profile` | 無 |
| 伺服端未經要求而送來,形狀與函數名單相同之訊息(使用端) | 當成函數名單,可能搶先使建構所回傳之Promise落定 | 不採用,名單只取自使用端自己之要求 | 自寫之伺服端須回覆`getFuncs`,並帶該請求之`_id` |
| 函數名稱為另一名稱之前段者,如`user`與`user.group`(使用端) | 視名單之次序:`user`在後者取代先前之`user.group` | 兩者皆可呼叫,與次序無關 | 無 |
| 名為`then`之函數,含`["then"]`等寫法(使用端) | 建構所回傳之Promise不落定,且該函數未經呼叫即執行 | 略過該名稱,其餘照常可用;`then.x`與`a.then`不受限 | 伺服端之函數改名 |
| 函數名稱之下層為數字者,如`a.0`(使用端) | `a`為陣列(其他下層名稱先綁定者除外);同時有`a.length`者無法呼叫`a.length` | `a`為一般物件,兩者皆可呼叫 | 不把`a`當成陣列使用(如`a.forEach`) |
| 函數名稱含方括號者(使用端) | 方括號成對才以路徑解讀;`a.b`與`a["b"]`指同一處時取用名單中較後者 | 一律以路徑解讀(同`lodash`之`toPath`),如`a[`以`a`提供;指同一處者取用較短者,與次序無關 | 名稱不用方括號 |
| 回覆之內容 | 含請求之`token`,`func`與其他鍵 | 只有`_id`與`output`;函數沒有正常完成者另有`reject: true` | 自寫之使用端只讀這三個鍵 |
| 伺服端執行期失敗交`opt.funLog`之引數 | `(msg, { fn, reason })`,`msg`尾端含錯誤類別,如`onClientChange failed (Error)` | `(msg, { fn, reason, errType, errCode }, err)`:`msg`為固定文字,錯誤類別與代碼在第2引數(`errCode`只在已知之代碼時才有,如系統錯誤代碼,檢查逾時之`TIMEOUT`),第3引數為遮蔽憑證後之錯誤,**含錯誤訊息**.未給`opt.funLog`者`console.warn`得前兩個引數.啟動後伺服器自身之錯誤,`reason`由`'start'`改為`'server'`;新增`'authenticate'`,`'filterFuncs'`,`'execFunction'`,`'noAuthenticate'`,`'reservedName'` | 以`reason`與`errType`判斷,不比對文字;第3引數不送到公開之處 |
| 使用端自行產生之錯誤訊息 | 輸入無法序列化與送出時拋錯者為`can not send: <函數名稱>, <原生錯誤訊息>`;送出失敗者為`connection is closed before getting the reply` | 依序為`can not serialize input`,`can not send: <函數名稱>`,`can not send: <函數名稱>`,皆不含原生錯誤訊息;`err.code`不變.對端沒有給可用之錯誤文字者,`err.message`為`unknown error`(原為空字串等) | 以`err.code`判斷 |
| 伺服端`opt.funcs` | 類別實例與`Object.create(父物件)`之自有函數可用;模組命名空間(`import * as`)視為未給;成員之存取器拋錯者以其原文拋錯 | 須為一般物件:類別實例與`Object.create(父物件)`視為未給;**模組命名空間可用**;無法讀取者(存取器拋錯,已撤銷之`Proxy`)以`invalid opt.funcs: must be a readable object`reject | 類別實例改給一般物件,如`{ ...instance }` |
| 伺服端`opt.maxMessageBytes` | 任何正整數 | 1至2147483647之整數,超出者取預設104857600 | 無(原超出者不會如所給之值生效) |
| 伺服端`opt.port`為`0` | 拒絕 | 由作業系統配一個空閒埠,實際埠取自回傳之`port`;無效時之訊息改為`invalid opt.port: must be an integer from 0 to 65535` | 比對該訊息者改用新文字 |
| 未給`opt.authenticate` | 不驗證,無提示 | 照舊不驗證,於啟動時提示一次(交`opt.funLog`,未給則`console.warn`;`reason`為`'noAuthenticate'`),不受`opt.debug`影響 | 需要驗證者給`opt.authenticate` |
| 使用端取得函數名單失敗(連上後驗證不通過,`opt.filterFuncs`失敗,回覆不是名單) | 驗證不通過與回覆不是名單者沒有任何通知 | 每條連線通知`opt.error`一次,錯誤之`code`為`W_COMOR_REMOTE_ERROR`;建構所回傳之Promise仍不落定,連線仍在時不自行重新要求 | 於`opt.error`處理 |
| 非升級之HTTP請求 | 回`426 Upgrade Required`並收完其本體 | 回同樣之426,隨即關閉該連線,不收本體;本體未送完者可能得到連線重設而收不到426.`CONNECT`沒有回覆而直接關閉連線(不變) | 無 |
| 握手網址之路徑以`//`起首而其後不能當成主機者,如`ws://localhost:8080//`(伺服端) | 取不到token,`opt.authenticate`收到空字串 | 照常取得token並驗證 | 無 |

新增:

* 伺服端`srv.close()`與使用端`pm.close()`,用法見〈用法〉.使用端關閉後,等待回覆中與其後之呼叫以`W_COMOR_CLOSED`拒絕,不再呼叫任何回呼.
* 輸入與結果各只序列化一次,故其`toJSON`各執行一次,所檢查者即為所送出者.
* `opt.filterFuncs`回傳之陣列只取其元素,不呼叫該陣列自身之`filter`(伺服端).
* 使用端之`opt.open`,`opt.close`,`opt.error`,`opt.reconn`拋錯者,例外照樣浮現(Node.js預設結束行程),但不再使重連停止,亦不使取得函數名單與其後之呼叫不落定.
* 使用端可於Web Worker內使用;`opt.url`只有尾端一個`#`者於瀏覽器亦可用.
* 伺服端`opt.host`(監聽位址),`opt.checkTimeoutMs`,`opt.logDetail`,見〈伺服端之選項〉.
* `opt.debug: true`時,`opt`內不認得之鍵另有警告(伺服端與使用端),如`invalid opt.hosts: unknown option, ignored`.
* 範例改為比對token與逐一列出可用之函數;原範例之`authenticate`一律通過,`filterFuncs`只擋名稱含`Hide`者(日後新增之函數即對全部使用者開放),曾照抄者請改寫.

### 晚於1.1.75(僅列行為改變;回覆之形狀`_id`、`output`、`reject`不變)

* 伺服端函數丟出或拒絕之值,改以wsemi `cvErr`轉為回覆之`output`(不含stack、憑證遮蔽;回覆之形狀不變,使用端仍以`W_COMOR_REMOTE_ERROR`拒絕):

| 函數丟出或拒絕之值 | 改前 | 改後 |
| --- | --- | --- |
| 函數(含類別);非錯誤物件之`message`為函數者 | 函數整段原始碼送到使用端;物件者為`{}` | `[Function]` |
| 含憑證之訊息(如連線字串) | 已遮蔽 | 不變(如`mongodb://***@…`);由`toJSON`或`toString`產出之文字原未遮蔽,現亦遮蔽 |
| 帶字串`message`之非錯誤物件(如`{ message: 'm', code: 'E1' }`) | 整個物件之JSON | 只有`message`之文字 |
| 錯誤之`code`為空字串、`NaN`、`Infinity` | 帶`code`(`NaN`與`Infinity`成`null`) | 不帶`code` |
| 他realm之錯誤(`vm`) | 當成一般物件(`err`為`{}`之類,無`name`) | 當成錯誤:`err`取訊息、帶`name` |
| 錯誤之`name`為空字串或非字串、`message`非字串 | 帶字串化之`name`與`message` | 不帶`name`;`err`改取`name`(仍無則`unknown error`) |
| 空字串、`NaN`、`Infinity` | `''`、`'null'`、`'null'` | `'unknown error'`、`'NaN'`、`'Infinity'` |
| 其他無字串`message`之物件:循環參照、含`BigInt`、只有`toString`、`toJSON`拋錯或回`undefined`、`Map`／`Set`／正規式、`Date`、字串物件、帶`cause`、`message`非字串 | 整個物件之JSON、`[object Object]`或`{}`(`Date`等帶引號) | 取得到文字者為該文字(循環處為`[Circular]`,帶`cause`者為去掉`cause`後之JSON),否則`unknown error` |
| 一般物件之巢狀超過6層;同一物件出現兩次;`Buffer` | 整個物件之JSON | 第6層以下為`[Deep]`;第二次出現處為`[Circular]`;`[Binary n bytes]` |

  其餘(訊息非空之`Error`、非空字串、一般物件、`undefined`、`null`、布林、有限數值、陣列)結果不變。
* 伺服端函數回傳值無法傳輸者一律回可辨識之拒絕(使用端以`W_COMOR_REMOTE_ERROR`拒絕,訊息`can not serialize output`):函數、Symbol、`toJSON`回傳`undefined`者,原本回覆缺`output`(使用端以`undefined`落定,與函數回傳`undefined`分不出),現改為拒絕;`BigInt`、循環參照、`toJSON`拋錯者原本即拒絕,不變。回傳`undefined`者回覆不含`output`、使用端以`undefined`落定,不變。
* 伺服端之`opt`為`undefined`或`null`時視為未給、各鍵取預設(原於建構時拋`invalid opt: must be a readable object`):未給`opt`即為埠8080、不驗證、無函數之伺服器。給了而非一般物件或無法讀取者仍拋同一訊息。

### 相對於1.1.67
僅列行為改變(傳輸格式`token`、`_id`、`func`、`input`、`output`、`wo`之形狀、1秒重連間隔與函數簽章不變):

* 使用端`opt.url`與`opt.token`給了即用於連線與每則訊息(原固定連`ws://localhost:8080`、握手token固定為`*`);未給或非非空字串者取`ws://localhost:8080`與`*`。握手網址之token由下層`w-websocket-client`以`encodeURIComponent`編碼(本套件傳原值,不自行編碼),伺服端解碼,故含空白、`=`、`&`、`#`、`%`、`+`、`/`、`?`、中文與emoji之token可往返(每則訊息帶原值);舊版使用端(未編碼)連到新伺服端時,字面之`+`保持為`+`,但含`&`或`%`之未編碼token無法往返;新版使用端連到未更新之舊版伺服端時,含需編碼字元之token因舊版伺服端不解碼而無法還原(單純字元之token不受影響)。`opt.url`可含路徑與既有查詢(路徑與其他查詢保留,既有之`token`參數被取代,不再強加尾斜線),不得含片段(`#`之後有內容者,如`#frag`),此類無法建立連線之網址之處置見後文。(`opt.url`給了而非非空字串者改為拒絕,協定與主機之限制,已於晚於1.1.76改變)
* 使用端`opt.token`給了而無效(非字串、空字串、含孤立代理碼元而無法編碼者)時,建構所回傳之Promise以`Error('invalid opt.token: must be a non-empty well-formed string')`reject(訊息不含傳入之值,不另加`code`),不建立任何連線、不起重連計時器;原先改用`*`連線。未給(`undefined`、`null`)仍取預設`*`。`opt`本身非一般物件(陣列、函數、類別實例等)時亦以`Error('invalid opt: must be a readable object')`reject(原先視為未給而連預設網址)。
* 使用端首次建構時下層無法建立連線(`opt.url`無法解析、含片段、為相對網址或`ws`與`wss`以外之協定等設定錯誤,重試不會自癒)時,建構所回傳之Promise以`Error('invalid opt.url: can not create a connection')`reject(訊息不回顯網址,不另加`code`),不建立連線、不起重連計時器、不通知`reconn`;原先每約1秒`reconn`重試而Promise永不落定。連線被拒、DNS失敗、握手被拒等經`error`與`close`事件者不受影響,仍每次失敗重連一次。(`http`、`https`、`ws+unix`等協定與不可用之主機亦改為拒絕,已於晚於1.1.76改變)
* 使用端一次連線失敗只觸發一次重連:下層`w-websocket-client`於`error`之後不再強制`close()`,由`ws`與瀏覽器自行觸發`close`,重連只由`close`觸發(間隔仍為1秒);`opt.error`收到之錯誤物件不變。
* 使用端之呼叫於下列情形皆會落定:回覆帶該次呼叫之`_id`即落定,`output`為`0`、`false`、空字串、`null`者原樣resolve,函數回傳`undefined`者resolve為`undefined`(原先永不落定);伺服端函數拒絕或拋錯者以`W_COMOR_REMOTE_ERROR`拒絕(原先得不到回覆);連線中斷時進行中之呼叫與連線中斷時發出之呼叫以`W_COMOR_DISCONNECTED`拒絕。
* 伺服端遠端輸入不使行程結束:每條連線先掛`error`;非一般物件之訊息(`null`、數字、字串、布林、陣列、無法解析者)忽略;函數與`onClientChange`之拋錯、拒絕皆被接住;無法序列化之回覆改以固定錯誤回覆;埠被占用等啟動失敗改交`opt.funLog(msg, { fn, reason: 'start' })`,未給則`console.warn`。`Server running at`改於實際開始監聽後才輸出。(啟動失敗改為reject,已於晚於1.1.76改變)
* 驗證:`authenticate`拋錯、reject、回傳非Promise者皆視為驗證不通過(握手以401拒絕,每則訊息回固定錯誤);`authenticate`或`filterFuncs`給了而非函數者於建構時拋錯(原先靜默不驗證);`undefined`與`null`視為未給。(直接回傳`true`者改為通過,給了而非函數者改為reject,已於晚於1.1.76改變)
* 函數清單依token計算並於呼叫時驗證:共用清單不被改寫,`filterFuncs`收到全部名稱之複本,其結果與`opt.funcs`自有之函數名稱取交集;`func`須為非空字串,清單外者(含原型鏈名稱、非函數值)一律回`can not find function`。(使用端之呼叫改為reject,已於晚於1.1.76改變)
* 錯誤訊息為固定詞彙(`can not authenticate token`、`can not find function`、`can not serialize output`),不含token、函數名稱與輸入。(增`can not filter functions`,已於晚於1.1.76改變)
* `opt.port`給了而無效者(如`0`、`70000`、`'abc'`、`1.5`、`Infinity`)於建構時拋錯,未給取8080,不寫回呼叫端之`opt`;`opt`給了而非一般物件者建構時拋錯(`undefined`與`null`視為未給,見〈晚於1.1.75〉)。(`0`改為有效,拋錯改為reject,已於晚於1.1.76改變)
* 新增伺服端`opt.maxMessageBytes`(單則訊息接收上限,預設104857600,傳給ws之`maxPayload`):超過者該連線被關閉(碼1009)。
* 使用端`opt`於建立時讀取一次且不寫回;`opt`未給亦可建立;`open`、`close`、`error`、`reconn`非函數者略過。伺服端`authenticate`、`filterFuncs`、`onClientChange`與使用端各回呼皆於建立時讀取後直接呼叫,函數內之`this`不再是`opt`(原為`opt.xxx(...)`之呼叫形式)。
* 舊版使用端連到新伺服端時,伺服端函數失敗之回覆(`{ err, name, code }`加`reject`旗標)被舊版使用端當成一般結果resolve,升級使用端才會收到拒絕。(被拒與找不到函數亦改以此表達,已於晚於1.1.76改變)

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-comor-websocket/global.html).