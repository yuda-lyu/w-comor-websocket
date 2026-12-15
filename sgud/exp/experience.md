# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

## 伺服端(2026-12-15 對齊安全與落定行為之一輪)

* **ws接收端之錯誤是連線物件上之`error`事件**:未遮罩之框、RSV位元、未定義之opcode、無效UTF-8、超過125位元組之控制框、被分段之控制框、無起始之延續框、超過`maxPayload`(碼1009)皆由接收端以`error`事件報告,連線物件上沒有監聽器即成為未捕捉例外而使行程結束.監聽器須是`connection`處理函數之第一行.
* **wsemi `maskDiagErr(err, secrets)`不要把請求之token當secrets傳**:它把secrets當子字串遮蔽,短token(如`u`)會把`func`遮成`f***nc`;預設(不傳secrets)只遮蔽網址帳密、`password=`與`token=`後之值,已足以達成「錯誤訊息不外洩憑證」.
* **wsemi `j2o`解析失敗回`{}`**:會讓無法解析之訊息走進`execFunction`,須用`j2o(str, { returnWithStateAndMsg: true })`以`state`區分.
* **握手網址之token解碼**:wsemi之`urlParse`不解碼且於`=`截斷,不可用;以`new URL(reqUrl, 'http://localhost')`取`search`,先把字面`+`換為`%2B`再交`URLSearchParams`(字面`+`保持`+`,相容舊使用端之未編碼token;新使用端以`encodeURIComponent`編碼,`+`為`%2B`).含`&`或`%`之未編碼舊token無法往返,屬已知限制.
* **下層`w-websocket-client`以`url + '/' + '?token=' + token`串接且不編碼**,並只改自己之`opt`;本套件於交給它之前先`encodeURIComponent(token)`,每則訊息則帶原值.它之`fError`先呼叫`opt.error`再`wsc.close()`,故連不上伺服器時`error`、`close`、重連各一次.
* **舊使用端對`output`為`0`、`false`、空字串、`null`永不落定**(舊碼以`get(data, 'output')`之真假判定),互通測試只含輸出為真值之合法呼叫.
* **失敗回覆之`reject`旗標只由伺服端設定**,不沿用請求所帶者(請求帶`reject: true`不得被原樣回彈);使用端只認布林`true`.

* **`JSON.parse`成功不代表`JSON.stringify`成功**:極深之巢狀陣列(如10萬層,以`'['.repeat(n)`組成)`JSON.parse`以非遞迴方式解出,`JSON.stringify`遞迴而拋`RangeError`.請求之`_id`若帶此值,伺服端以`_id`組失敗回覆時再序列化即拋錯,直接使行程結束(外審以實測重現).`send`之退回路徑須自成一層`try/catch`,最後退到不帶`_id`之固定回覆.
* **使用端對遠端與本地錯誤之取字串須防敵意物件**:`String({ toString: 1 })`拋`TypeError`、lodash `get`讀拋錯之存取器亦拋;以`textOf(fn)`包住並回空字串.token之`encodeURIComponent`遇孤立代理字元拋`URIError`,須於讀取時以`isEncodable`擋下(視為未給).lodash `set`綁函數路徑遇`a[0]`與`a.length`互相衝突拋`RangeError`,須逐筆`try/catch`.
* **舊版(1.1.67)使用端忽略`opt.url`、`opt.token`**:固定連`ws://localhost:8080`、token恆為`*`.以舊使用端對新伺服器做互通時,伺服器須綁8080,且依token之案無從驗;新使用端對舊伺服器則握手token經編碼而舊伺服器不解碼(單純字元不受影響).
* **ws之錯誤與`execFunction`不要再加一層`.catch`補保險**:`execFunction`與`send`已不會拒絕,再加`.catch`只會產生一個無法被任何測試殺死之等價變異.
* **`rd.int(key, def, spec, desc)`只收4個引數**,第5個被忽略(預設值之說明由`def`自動取得);`rd(key, def, check, desc, defDesc)`才有第5個.把`defDesc`抄給`rd.int`會成為變異檢查揪出之死引數.
* **`ws`之`send`僅於CONNECTING狀態同步拋錯**(OPEN、CLOSING、CLOSED皆不同步拋錯,實測CLOSED之回呼亦無錯誤);本套件於`readyState === OPEN`才`send`,故`send`外層之`catch`為不可達之防禦碼,其內容之變異屬等價(證據腳本以4種輸入含2 MB與三種狀態實測,並以CONNECTING為對照組).
* **使用端之`core`內`new WSC`之`catch`不可達**:下層`w-websocket-client`之建構式自己接住`new WebSocket`之錯誤(如網址不合法)並回傳`{ error }`,不拋錯;故網址無法建立連線之案須以「下層回傳`error`物件」之路徑測(每約1秒`reconn`重試、不開連線、主Promise維持等待).
* **變異檢查之處置慣例**:存活者三種處置——補案(以重跑轉紅證明)、移除死碼或冗餘(重跑顯示`gone`)、等價(附可重跑之證據腳本);變異工具之「測試目錄內無引用 src/ 之字樣」警告對經`test/tools`載入`src`者為誤報.

## 測試

* **會使行程結束之案一律於子行程跑,子行程不裝任何全域錯誤處理器**:以離開碼0與「其後另一條連線仍可呼叫」為證據;`test/tools/comorWsChild.mjs`以改寫`net.Server.prototype.listen`強制綁空閒埠(伺服器預設8080,測試不綁常用埠)並記錄伺服器要求之埠.
* **送不合規之框要用`net`自行握手再手組框**(`ws`客戶端不會送出未遮罩或RSV位元之框);`frame()`與`openNet()`見`test/tools/comorWsTools.mjs`.
* **使用端無`close()`**:每1秒重連之計時器使行程不結束,且前一案之使用端可能連到後一案以同一埠起之夾具.`trackReconn()`把呼叫堆疊含`WComorWebsocketClient`之1000ms計時器`unref`、於每案結束時清除並暫停排程;`npm test`為`--parallel`且無`--exit`,不做這件事則測試行程不會結束.
* **mocha不把案內之`unhandledRejection`判為失敗**:自行以`watchUnhandled()`收集(同一rejection收到2次,以Set去重),afterEach只記錄、after才失敗.拒絕之Promise若先於處理器掛上而被觸發(例:先`await`伺服器結束事件,之後才對進行中之呼叫掛`settle`),即被計為未處理;須在觸發拒絕之動作之前先掛處理器.
* **ws之`verifyClient`給兩個參數即為非同步**:被扣住之握手連線不在`wss.clients`,夾具關閉伺服器前須先放行,否則`close`不會完成.
* **使用端待回覆表為內部私有**:以`spyPendings()`(包`Map.prototype.set`記錄曾以字串為鍵登記之Map)與`spyEvem()`(包eventemitter3之`on`)斷言落定後不殘留.
* **修前版取法**:已發布之舊版(`npm pack`)與動工前之`src`複本可由`CW_CLIENT_SRC`、`CW_SERVER_SRC`環境變數替換受測之`src`夾;複本放在本套件之`./tmp`下時,裸名匯入向上解析到本套件之`node_modules`.
* **`git diff --no-index`於兩夾相同時無輸出**,比對已發布版與動工前之`src`是否逐位相同時以此判定(同時看`--stat`).
* eslint:`cb(true)`觸發`n/no-callback-literal`(改傳變數);夾具刻意拋非Error之值須以`// eslint-disable-next-line no-throw-literal`註明;對`Map.prototype`之攔截須`no-extend-native`註明.
