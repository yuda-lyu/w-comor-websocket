import WComorWebsocketServer from './src/WComorWebsocketServer.mjs'
//import WComorWebsocketServer from './dist/w-comor-websocket-server.umd.js'

function random(min, max) {
    return Math.floor(Math.random() * max) + min
}

function getOpt(port) {
    return {
        port,
        authenticate: async (token) => {
            //恰為true才通過, 其餘一律拒絕
            return ['token-of-user', 'token-of-admin'].includes(token)
        },
        filterFuncs: async (token, funcs) => {
            //逐一列出各使用者可呼叫之函數, 未列者(含日後新增之函數)不開放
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
}

function start(port) {
    new WComorWebsocketServer(getOpt(port))
        .then(function(srv) {
            console.log(`Server[port:${srv.port}] started`)
            //srv.close()可關閉伺服器
        })
        .catch(function(err) {
            //opt無效或啟動失敗(如埠被占用)
            console.log(`Server[port:${port}] can not start:`, err)
        })
}

start(8080)
start(8081)

//node srv.mjs
