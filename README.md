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
- 適用:使用端與伺服端在同一台機器,且伺服端開8080埠(現版使用端之連線位址固定,見不適用第1條)
- 不適用:使用端要連`ws://localhost:8080`以外之位址,或以token驗證身分:現版`opt.url`與`opt.token`未傳給連線層(固定連`ws://localhost:8080`,連線階段之token固定為`*`)
- 不適用:伺服端函數可能拒絕、拋錯或回傳假值(`0`、`false`、空字串、`null`、`undefined`),或連線可能中斷:現版該呼叫之Promise永不resolve或reject;函數拒絕或拋錯時,伺服端行程另因未處理之rejection而終止
- 不適用:伺服端之埠可被不受信任之對象連到
- 不適用:依token限制各使用者可呼叫之函數(現版`filterFuncs`之結果未依token區分)
- 不適用:使用端要接收伺服端廣播,請用`w-converws`

不適用第1至4條之情形,請改用`w-comor-socketio`或`w-comor-hapi`。

## API 一覽
<!-- wpt:api:start -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WComorWebsocketClient | opt, [opt.url], [opt.token], opt.open, opt.close, opt.error, opt.reconn | 建立WebSocket使用者(Node.js與Browser)端物件 |
| WComorWebsocketServer | opt, [opt.port], opt.authenticate, [opt.funcs] | 建立WebSocket伺服器 |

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
    port: 8080, //使用端固定連8080埠
    funcs: {
        add: async ({ p1, p2 }) => p1 + p2,
    },
})

//使用端, opt須給物件
new WComorWebsocketClient({})
    .then(async (wo) => {
        let r = await wo.add({ p1: 1, p2: 2 })
        console.log(r)
        // => 3
        process.exit(0) //示範用: 伺服端與使用端未提供停止方法
    })
```

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-comor-websocket/global.html).