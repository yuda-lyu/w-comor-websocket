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
- 適用:使用端以`opt.url`連到伺服端,以`opt.token`驗證身分(`authenticate`),並依token限制可呼叫之函數(`filterFuncs`);每次呼叫之Promise必定resolve或reject,伺服端函數拒絕、拋錯或回傳假值(`0`、`false`、空字串、`null`、`undefined`)皆可正確回到使用端
- 適用:伺服端之埠會被不可信之使用端連到時,遠端傳來之任何訊息或不合規之框,皆不會使伺服端行程結束,僅該連線被關閉或該則訊息被忽略
- 不適用:需要TLS(wss)或連線速率限制:伺服端不提供,須置於提供這些功能之前置代理之後
- 不適用:使用端要主動關閉連線:使用端沒有`close()`,連線中斷後固定每1秒自動重連
- 不適用:使用端要接收伺服端廣播,請用`w-conver-ws`

## API 一覽
<!-- wpt:api:start -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WComorWebsocketClient | opt, [opt.url], [opt.token], opt.open, opt.close, opt.error, opt.reconn, [opt.debug], [opt.funLog] | 建立WebSocket使用者(Node.js與Browser)端物件 |
| WComorWebsocketServer | [opt], [opt.port], [opt.authenticate], [opt.filterFuncs], [opt.funcs], [opt.onClientChange], [opt.maxMessageBytes], [opt.debug], [opt.funLog] | 建立WebSocket伺服器 |

<!-- wpt:api:end -->

## Parts
`w-comor-websocket` includes 2 parts: 
* `w-comor-websocket-server`: for nodejs server
* `w-comor-websocket-client`: for nodejs and browser client

## Installation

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
    authenticate: function(token) { 
        //authenticate user by token
        return new Promise(function(resolve, reject) {
            setTimeout(function() {
                resolve(true)
            }, 1000)
        })
    },
    filterFuncs: function(token, funcs) {
        //resolve funcs by authenticating user
        return new Promise(function(resolve, reject) {
            funcs = funcs.filter(function(v) {
                return v.indexOf('Hide') < 0
            })
            resolve(funcs)
        })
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
        'addHide': function({ p1, p2 }) {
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
```

#### Example for `w-comor-websocket-client`:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-comor-websocket/blob/master/scla.mjs)]
```alias
import WComorWebsocketClient from 'w-comor-websocket/dist/w-comor-websocket-client.umd.js'

//opt
let opt = {
    url: 'ws://localhost:8080',
    token: '*',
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

//WComorWebsocketClient
new WComorWebsocketClient(opt)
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
    token: '*',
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

//伺服端
new WComorWebsocketServer({
    port: 8080,
    funcs: {
        add: async ({ p1, p2 }) => p1 + p2,
    },
})

//使用端, url與token未給時分別取'ws://localhost:8080'與'*'
new WComorWebsocketClient({ url: 'ws://localhost:8080' })
    .then(async (wo) => {
        let r = await wo.add({ p1: 1, p2: 2 })
        console.log(r)
        // => 3
        process.exit(0) //示範用: 伺服端與使用端未提供停止方法
    })
```

呼叫失敗時Promise以`Error`拒絕,依`err.code`區分:

| `err.code` | 情形 |
| --- | --- |
| `W_COMOR_REMOTE_ERROR` | 伺服端函數拒絕或拋錯,或回傳值無法傳輸;`err.message`為伺服端回傳之訊息(已遮蔽網址帳密、`password=`與`token=`後之值;回傳值無法傳輸者為`can not serialize output`),`err.remoteName`與`err.remoteCode`為伺服端錯誤之名稱與代碼(有才有) |
| `W_COMOR_INVALID_INPUT` | 輸入無法序列化(如BigInt、循環參照),不送出 |
| `W_COMOR_DISCONNECTED` | 已送出而等待回覆時連線中斷,或呼叫當下尚未連線(含中斷後重連期間,不排隊、不於重連後重送) |

## Breaking changes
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
| 其他無字串`message`之物件:循環參照、含`BigInt`、只有`toString`、`toJSON`拋錯或回`undefined`、`Map`／`Set`／正規式、`Date`、字串物件、帶`cause`、`message`非字串 | 整個物件之JSON、`[object Object]`或`{}`(`Date`等帶引號) | 取得到文字者為該文字(循環處為`[Circular]`,帶`cause`者為`cause`之訊息),否則`unknown error` |
| 一般物件之巢狀超過6層;同一物件出現兩次;`Buffer` | 整個物件之JSON | 第6層以下為`[Deep]`;第二次出現處為`[Circular]`;`[Binary n bytes]` |

  其餘(訊息非空之`Error`、非空字串、一般物件、`undefined`、`null`、布林、有限數值、陣列)結果不變。
* 伺服端函數回傳值無法傳輸者一律回可辨識之拒絕(使用端以`W_COMOR_REMOTE_ERROR`拒絕,訊息`can not serialize output`):函數、Symbol、`toJSON`回傳`undefined`者,原本回覆缺`output`(使用端以`undefined`落定,與函數回傳`undefined`分不出),現改為拒絕;`BigInt`、循環參照、`toJSON`拋錯者原本即拒絕,不變。回傳`undefined`者回覆不含`output`、使用端以`undefined`落定,不變。
* 伺服端之`opt`為`undefined`或`null`時視為未給、各鍵取預設(原於建構時拋`invalid opt: must be a readable object`):未給`opt`即為埠8080、不驗證、無函數之伺服器。給了而非一般物件或無法讀取者仍拋同一訊息。

### 相對於1.1.67
僅列行為改變(傳輸格式`token`、`_id`、`func`、`input`、`output`、`wo`之形狀、1秒重連間隔與函數簽章不變):

* 使用端`opt.url`與`opt.token`給了即用於連線與每則訊息(原固定連`ws://localhost:8080`、握手token固定為`*`);未給或非非空字串者取`ws://localhost:8080`與`*`。握手網址之token由下層`w-websocket-client`以`encodeURIComponent`編碼(本套件傳原值,不自行編碼),伺服端解碼,故含空白、`=`、`&`、`#`、`%`、`+`、`/`、`?`、中文與emoji之token可往返(每則訊息帶原值);舊版使用端(未編碼)連到新伺服端時,字面之`+`保持為`+`,但含`&`或`%`之未編碼token無法往返;新版使用端連到未更新之舊版伺服端時,含需編碼字元之token因舊版伺服端不解碼而無法還原(單純字元之token不受影響)。`opt.url`可含路徑與既有查詢(路徑與其他查詢保留,既有之`token`參數被取代,不再強加尾斜線),不得含片段(`#`之後有內容者,如`#frag`),此類無法建立連線之網址之處置見後文。
* 使用端`opt.token`給了而無效(非字串、空字串、含孤立代理碼元而無法編碼者)時,建構所回傳之Promise以`Error('invalid opt.token: must be a non-empty well-formed string')`reject(訊息不含傳入之值,不另加`code`),不建立任何連線、不起重連計時器;原先改用`*`連線。未給(`undefined`、`null`)仍取預設`*`。`opt`本身非一般物件(陣列、函數、類別實例等)時亦以`Error('invalid opt: must be a readable object')`reject(原先視為未給而連預設網址)。
* 使用端首次建構時下層無法建立連線(`opt.url`無法解析、含片段、為相對網址或`ws`與`wss`以外之協定等設定錯誤,重試不會自癒)時,建構所回傳之Promise以`Error('invalid opt.url: can not create a connection')`reject(訊息不回顯網址,不另加`code`),不建立連線、不起重連計時器、不通知`reconn`;原先每約1秒`reconn`重試而Promise永不落定。連線被拒、DNS失敗、握手被拒等經`error`與`close`事件者不受影響,仍每次失敗重連一次。
* 使用端一次連線失敗只觸發一次重連:下層`w-websocket-client`於`error`之後不再強制`close()`,由`ws`與瀏覽器自行觸發`close`,重連只由`close`觸發(間隔仍為1秒);`opt.error`收到之錯誤物件不變。
* 使用端之每次呼叫必定落定:回覆帶該次呼叫之`_id`即落定,`output`為`0`、`false`、空字串、`null`者原樣resolve,函數回傳`undefined`者resolve為`undefined`(原先永不落定);伺服端函數拒絕或拋錯者以`W_COMOR_REMOTE_ERROR`拒絕(原先伺服端行程因未處理之rejection而結束);連線中斷時進行中之呼叫與連線中斷時發出之呼叫以`W_COMOR_DISCONNECTED`拒絕。
* 伺服端遠端輸入不使行程結束:每條連線先掛`error`;非一般物件之訊息(`null`、數字、字串、布林、陣列、無法解析者)忽略;函數與`onClientChange`之拋錯、拒絕皆被接住;無法序列化之回覆改以固定錯誤回覆;埠被占用等啟動失敗改交`opt.funLog(msg, { fn, reason: 'start' })`,未給則`console.warn`。`Server running at`改於實際開始監聽後才輸出。
* 驗證:`authenticate`拋錯、reject、回傳非Promise者皆視為驗證不通過(握手以401拒絕,每則訊息回固定錯誤);`authenticate`或`filterFuncs`給了而非函數者於建構時拋錯(原先靜默不驗證);`undefined`與`null`視為未給。
* 函數清單依token計算並於呼叫時驗證:共用清單不被改寫,`filterFuncs`收到全部名稱之複本,其結果與`opt.funcs`自有之函數名稱取交集;`func`須為非空字串,清單外者(含原型鏈名稱、非函數值)一律回`can not find function`。
* 錯誤訊息為固定詞彙(`can not authenticate token`、`can not find function`、`can not serialize output`),不含token、函數名稱與輸入。
* `opt.port`給了而無效者(如`0`、`70000`、`'abc'`、`1.5`、`Infinity`)於建構時拋錯,未給取8080,不寫回呼叫端之`opt`;`opt`給了而非一般物件者建構時拋錯(`undefined`與`null`視為未給,見〈晚於1.1.75〉)。
* 新增伺服端`opt.maxMessageBytes`(單則訊息接收上限,預設104857600,傳給ws之`maxPayload`):超過者該連線被關閉(碼1009)。
* 使用端`opt`於建立時讀取一次且不寫回;`opt`未給亦可建立;`open`、`close`、`error`、`reconn`非函數者略過。伺服端`authenticate`、`filterFuncs`、`onClientChange`與使用端各回呼皆於建立時讀取後直接呼叫,函數內之`this`不再是`opt`(原為`opt.xxx(...)`之呼叫形式)。
* 舊版使用端連到新伺服端時,伺服端函數失敗之回覆(`{ err, name, code }`加`reject`旗標)被舊版使用端當成一般結果resolve,升級使用端才會收到拒絕。

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-comor-websocket/global.html).