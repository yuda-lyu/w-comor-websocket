# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

## 伺服端(2026-12-15 對齊安全與落定行為之一輪)

* **ws接收端之錯誤是連線物件上之`error`事件**:未遮罩之框、RSV位元、未定義之opcode、無效UTF-8、超過125位元組之控制框、被分段之控制框、無起始之延續框、超過`maxPayload`(碼1009)皆由接收端以`error`事件報告,連線物件上沒有監聽器即成為未捕捉例外而使行程結束.監聽器須是`connection`處理函數之第一行.
* **wsemi `maskDiagErr(err, secrets)`不要把請求之token當secrets傳**:它把secrets當子字串遮蔽,短token(如`u`)會把`func`遮成`f***nc`;預設(不傳secrets)只遮蔽網址帳密、`password=`與`token=`後之值,已足以達成「錯誤訊息不外洩憑證」.
* **wsemi `j2o`解析失敗回`{}`**:會讓無法解析之訊息走進`execFunction`,須用`j2o(str, { returnWithStateAndMsg: true })`以`state`區分.
* **握手網址之token解碼**:wsemi之`urlParse`不解碼且於`=`截斷,不可用;以`new URL(reqUrl, 'http://localhost')`取`search`,先把字面`+`換為`%2B`再交`URLSearchParams`(字面`+`保持`+`,相容舊使用端之未編碼token;新使用端以`encodeURIComponent`編碼,`+`為`%2B`).含`&`或`%`之未編碼舊token無法往返,屬已知限制.
* **下層`w-websocket-client`舊版(1.0.112以前)以`url + '/' + '?token=' + token`串接且不編碼**,其`fError`先呼叫`opt.error`再強制`wsc.close()`;故舊版時本套件於交給它之前先`encodeURIComponent(token)`.新版(見下〈使用端(配合下層新版)〉)改由下層編碼並保留路徑與既有查詢,`error`之後不再強制`close()`.
* **舊使用端對`output`為`0`、`false`、空字串、`null`永不落定**(舊碼以`get(data, 'output')`之真假判定),互通測試只含輸出為真值之合法呼叫.
* **失敗回覆之`reject`旗標只由伺服端設定**,不沿用請求所帶者(請求帶`reject: true`不得被原樣回彈);使用端只認布林`true`.

* **`JSON.parse`成功不代表`JSON.stringify`成功**:極深之巢狀陣列(如10萬層,以`'['.repeat(n)`組成)`JSON.parse`以非遞迴方式解出,`JSON.stringify`遞迴而拋`RangeError`.請求之`_id`若帶此值,伺服端以`_id`組失敗回覆時再序列化即拋錯,直接使行程結束(外審以實測重現).`send`之退回路徑須自成一層`try/catch`,最後退到不帶`_id`之固定回覆.
* **使用端對遠端與本地錯誤之取字串須防敵意物件**:`String({ toString: 1 })`拋`TypeError`、lodash `get`讀拋錯之存取器亦拋;以`textOf(fn)`包住並回空字串.token之`encodeURIComponent`遇孤立代理字元拋`URIError`,須於讀取時以`isEncodable`擋下(原視為未給,現給了而無效即reject,見下〈使用端(配合下層新版)〉).lodash `set`綁函數路徑遇`a[0]`與`a.length`互相衝突拋`RangeError`,須逐筆`try/catch`.
* **舊版(1.1.67)使用端忽略`opt.url`、`opt.token`**:固定連`ws://localhost:8080`、token恆為`*`.以舊使用端對新伺服器做互通時,伺服器須綁8080,且依token之案無從驗;新使用端對舊伺服器則握手token經編碼而舊伺服器不解碼(單純字元不受影響).
* **ws之錯誤與`execFunction`不要再加一層`.catch`補保險**:`execFunction`與`send`已不會拒絕,再加`.catch`只會產生一個無法被任何測試殺死之等價變異.
* **`rd.int(key, def, spec, desc)`只收4個引數**,第5個被忽略(預設值之說明由`def`自動取得);`rd(key, def, check, desc, defDesc)`才有第5個.把`defDesc`抄給`rd.int`會成為變異檢查揪出之死引數.
* **`ws`之`send`僅於CONNECTING狀態同步拋錯**(OPEN、CLOSING、CLOSED皆不同步拋錯,實測CLOSED之回呼亦無錯誤);本套件於`readyState === OPEN`才`send`,故`send`外層之`catch`為不可達之防禦碼,其內容之變異屬等價(證據腳本以4種輸入含2 MB與三種狀態實測,並以CONNECTING為對照組).
* **使用端之`core`內`new WSC`之`catch`於真實下層不可達**:下層`w-websocket-client`之建構式自己接住`new WebSocket`之錯誤(如網址不合法)並回傳`{ error }`,不拋錯;故網址無法建立連線之案以「下層回傳`error`物件」之路徑測(首次建構即reject、不起計時器、夾具未收到握手).`catch`分支與「重連時才遇`{ error }`」(公開API無法使`url`於重連時改變)以替身下層`test/tools/comorWsStubWsc.mjs`覆蓋:測試把受測之`src`複本到`test/_tmp/c3-later-error/`,只把下層之匯入換為同夾之替身(換前斷言原匯入恰出現一次),替身依`globalThis.__cwStubPlan`逐次回傳假連線(`connect`:`open`、回覆`getFuncs`、約50 ms後`close`;`refuse`:未`open`即`close`)、`{ error }`或拋錯.替身不放在`node_modules/w-websocket-client/src/`下:解析掛鉤以路徑後綴`/node_modules/w-websocket-client/src/WWebsocketClient.mjs`辨識下層,放在該處會被導向真正之下層而使替身失效(實測`calls`為0).
* **變異檢查之處置慣例**:存活者三種處置——補案(以重跑轉紅證明)、移除死碼或冗餘(重跑顯示`gone`)、等價(附可重跑之證據腳本);變異工具之「測試目錄內無引用 src/ 之字樣」警告對經`test/tools`載入`src`者為誤報.

## 使用端(配合下層新版)

* **編碼責任只在下層一處**:下層`w-websocket-client`新版改為以`URL`組網址並自行`encodeURIComponent(token)`,本層傳原token;若本層仍先編碼即雙重編碼(下層預跑時〈C1〉16案與〈C6〉3案紅,例:期望`/?token=a%3Db`實得`/?token=a%253Db`).每則訊息之token本來就是原值.
* **`opt.token`以`rd.strict`先於其餘鍵讀**:未給(`undefined`、`null`)取`*`;給了而無效(非字串、空字串、含孤立代理碼元、取值拋錯)或`opt`本身非一般物件(陣列、函數、類別實例、已撤銷之Proxy,`rd.strict`皆報`invalid opt: must be a readable object`)即`pm.reject(err); return pm`.`new`一個回傳物件之函數得到該物件,故呼叫端拿到的是reject之Promise而非同步拋錯;須先於`url`等其餘鍵讀,這樣拒收前沒有任何副作用(連`debug`警告之「每行程每鍵一次」額度都不消耗),也不會走到`core()`.訊息不含傳入之值(取值拋錯之存取器訊息亦不外洩).
* **重連只掛在`onClose`**:下層新版於`error`之後不再強制`close()`,`ws`與瀏覽器於連線失敗之各路徑自行觸發`close`恰一次;`onError`若亦重連,一次失敗即重連兩次且逐輪倍增(兩條鏈各自再失敗).測此規則不要計時間內之次數(負載下漂移),看事件序列是否為`error, close, reconn`之循環,加「第k次重連不早於首次`close`後約k秒」(倍增時第2次重連在約1秒而非2秒).
* **拒收案之「不建立連線、不起計時器」之觀察**:`ws`於建構時即同步呼叫`http.request`,以`spyHttpRequest(夾具埠, 夾具埠)`攔截可在建構當下斷言0次;重連計時器以`trackReconn().pending()`;另加150 ms否定觀察窗確認夾具收到0個握手、無回呼.`process.getActiveResourcesInfo()`之TCP項只作`<=`比較(前案之連線可能正在關閉).
* **測下層尚未發布之新版**:以`NODE_OPTIONS=--import=<掛鉤>`加`module.registerHooks`之`resolve`掛鉤,把`node_modules/w-websocket-client/src/WWebsocketClient.mjs`之解析導向下層工作樹之檔;掛鉤須記命中(附加寫入之紀錄檔,每行程結束印命中數;平行worker各自一個行程),並先以正例證明生效;`HOOK_SAME_WS=1`使下層新檔之`ws`改由本庫副本解析,讓測試對`ws`原型之替換作用於同一份.不帶掛鉤時(`node_modules`內為舊下層)之結果是另一組合,舊下層不編碼,特殊字元token之案預期紅,該組合不發布.
* **`url`含片段(`#frag`;尾端空片段`#`可連)、相對網址、非ws協定時下層回傳`{ error }`**:此為設定錯誤(`url`於建構時讀一次,重試不會自癒);原為`core()`每秒重連而建構之Promise永不落定,現改為首次建構(首次呼叫`core()`,旗標`started`)即以固定訊息`invalid opt.url: can not create a connection`reject並停止(不起計時器、不通知`reconn`;見規則帳本C3).「首次」是首次呼叫`core()`,不是「曾經`open`過」:首次嘗試連線失敗而未曾`open`者,其後重連遇`{ error }`亦維持重連(替身下層案釘住該語意,改成「曾`open`」之變異被殺).連線被拒、DNS失敗、握手被拒等走`error`與`close`事件者不受影響.

## 錯誤回覆改用`cvErr`、回傳值無法傳輸之拒絕、`opt`未給取預設(2026-12-22,cw1209)

* **Node 26(V8 14.6)之`JSON.stringify`改為迭代式**:純巢狀陣列(如20萬層)已不拋`RangeError`,未改碼之HEAD即有5案`_id含極深之巢狀陣列`紅.改以`{"toJSON":0,"d":[[[…]]]}`(非函數之`toJSON`鍵使引擎走慢路徑仍遞迴),並於案內先以`assert.throws(() => JSON.stringify(JSON.parse(idText)), RangeError)`斷言前提成立;只改輸入、斷言不動.引擎一升級即可能使「靠引擎限制造成失敗」之案失去前提,故此類案一律附前提斷言.
* **`JSON.stringify`對函數、Symbol、`toJSON`回傳`undefined`之物件是省略鍵而不是拋錯**:回覆缺`output`,使用端以`undefined`落定,與函數回傳`undefined`分不出.須在寫入回覆前以`isOmitted`判;拋錯類(BigInt、循環參照、`toJSON`拋錯)已由`send`之`catch`處理,`isOmitted`內對`toJSON`之試序列化拋錯時回`false`交給`send`.
* **以wsemi共用函數取代自寫轉換函數前,先以敵意值清單對拍新舊輸出**:本輪95值中39值不同,任務書之差異表只列5類;其餘如`name`空字串或非字串改為不帶、`message`非字串改取`name`、`{ message: '' }`為`unknown error`、`{ a: 1, cause: new Error('c') }`回`c`、`Date`/`RegExp`/`Map`之文字不同、`toJSON`/`toString`產出之憑證改為遮蔽.README之行為變更表以對拍實測列,不以「其餘結果不變」帶過.
* **函數函式庫之`jsdoc`預設不含`.mjs`**(回報`There are no input files to process`而非錯誤):以臨時設定之`includePattern: ".+\\.m?js$"`跑,輸出夾放`./tmp`.
* **伺服端明確之`opt`檢查與`rd.strictInt`拋同一訊息**(`invalid`、`unreadable`時`getOptReader`之嚴格讀取即拋),故其變異(`||`→`&&`)為等價:以`--custom`兩項佐證——整段移除存活、連拒收一併移除(以空物件重建讀取器)被〈W8〉殺.保留明確檢查,不倚賴讀取次序.
* **`isOmitted`之`&&`改`||`(一般物件多序列化一次)不靠行為差異看不出來**:有副作用之存取器才現形(回覆值變2);以`getterCountOut`案釘住「一般物件只序列化一次」.帶`toJSON`之物件本就序列化兩次(判省略一次、回覆一次),與同系列參考實作同形,`toJSON`回傳值不固定者回覆之值與只序列化一次不同.
* **變異檢查之耗時**:全套約1分鐘之套件,序列跑(`--no-parallel`)且多套件同時占CPU時,38項用70分鐘;`--rerun`與`--custom`各5至10分鐘,排鎖另等.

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
* **`api-server`〈W6〉「握手網址未帶token」案於全套平行跑偶發紅(已修)**(2026-12-15 全套7次中1次,期望`['']`實得`[]`;單檔序列跑8次全綠):該案於原生`ws`連線`open`後立即斷言子行程經stdout回報之`auth`事件,兩條通道(握手之101與回覆走ws,事件走子行程之管道)無先後保證,負載下事件可能尚未到.**確定性重現**:預載模組包`child.stdout.on('data')`加`setTimeout`延遲(環境變數給毫秒),延遲100毫秒時修前40案紅(不只〈W6〉,凡「連線後立即斷言事件」與「取基準筆數」之案皆紅);修後延遲100、400毫秒皆218案全綠,單檔連跑20次全綠.**修法**:`waitCount`(等某類事件累計至少n筆;事件經同一條stdout依序到達,等到某筆即其前之事件皆已讀入)、`authTokens`;「取基準筆數」與「斷言事件未出現」之前先`flushEvents`(經連線送一則token為本次獨有標記之`getFuncs`,等該標記之`authenticate`事件出現,即屏障);不放寬斷言、不重試.同形站點見`test/api-server.test.mjs`之〈W1〉〈W3〉〈W4〉〈W6〉〈W9〉(搜`waitCount`、`authTokens`、`flushEvents`);新增此類案時一律先等事件再斷言.
* **變異檢查只對相對基準之改動行產生變異**(本輪使用端僅9項,皆被殺):被刪之行(如`onError`內原有之重連)與未改動之行不產生變異,須另以`--custom`寫出(成對之錨點取代,`expect: killed`),本輪補12項(雙重編碼、逐則訊息編碼、嚴格改寬鬆、拒收後不返回、同步拋錯、多加`code`、回顯值、token延後讀、`onError`亦重連、url丟查詢、url丟路徑、url加尾斜線).
