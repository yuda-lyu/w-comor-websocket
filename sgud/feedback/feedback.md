# 回饋

任務結束時對自有套件、全域技能、全域設定之調整提案,一條一列,只增不改(處置結果另記一列,寫明承接哪一列).欄位:日期、類別、對象、內容、依據.

| 日期 | 類別 | 對象 | 內容 | 依據 |
| --- | --- | --- | --- | --- |
| 2026-12-15 | 自有套件 | w-websocket-client | 握手網址以`opt.url + '/' + '?token=' + opt.token`組成,token未編碼:含`&`、`#`、`%`、空白或非ASCII字元之token會使網址被截斷或誤解,伺服端取不到原值.本套件已於使用端先以`encodeURIComponent`編碼並於伺服端解碼以規避,但其他使用該套件者仍會踩到;建議於該套件內編碼(並同時留意既有使用端傳入已編碼token之相容) | `node_modules/w-websocket-client/src/WWebsocketClient.mjs:87` |
| 2026-12-15 | 自有套件 | w-comor-mqtt | 伺服端對遠端輸入之處置與本套件修正前同形:`authenticate`只掛`.then`而無`catch`、`filterFuncs`與`onClientChange`未加防護(拋錯或拒絕成為未處理之rejection)、`execFunction`之`catch`只`console.log`、錯誤訊息回顯token(`can not authenticate token: ${token}`)與函數名;使用端寫回`opt.url`/`opt.token`,且以`get(data,'_id') && get(data,'output') !== undefined`判落定(輸出為假值之回覆永不落定) | `w-comor-mqtt` `src/WComorMqttServer.mjs:128-131,162-169,194-196,209-211,264,367,385`;`src/WComorMqttClient.mjs:146-150,398` |
| 2026-12-15 | 自有套件 | w-comor-socketio | 無法解析之訊息仍進入`execFunction`(JSDoc稱不處理);`execFunction`呼叫處無`.catch`;`authenticate`接受同步之真值(`await fnAuth(token)`);函數過濾以`funcs.includes(v)`而未檢查`isestr` | `w-comor-socketio` `src/WComorSocketioServer.mjs:417-431,429,235,174` |
| 2026-12-15 | 自有套件 | w-comor-hapi | 伺服端回覆`JSON.stringify(data)`無退回路徑(BigInt、循環參照之輸出使請求被拒);`delete data['reject']`於非物件載荷時拋錯;使用端以原始輸出物件(非Error)拒絕,`catch`丟棄錯誤細節 | `w-comor-hapi` `src/WComorHapiServer.mjs:270,337,304,370`;`src/WComorHapiClient.mjs:167,173-182` |
| 2026-12-15 | 自有套件 | w-websocket-client | 建構時直接寫回呼叫端傳入之`opt.url`、`opt.token`之預設值,違反「只讀不寫回呼叫端opt」之慣例(本套件以傳入自有複本之方式規避) | `node_modules/w-websocket-client/src/WWebsocketClient.mjs:61-65` |
| 2026-12-15 | 全域設定 | 主控之變異檢查工具 | 對經`test/tools`共用層載入src之測試(測試檔本身不出現`src/`字樣),每次起跑皆印「測試目錄內無引用 src/ 之字樣(測試可能經 dist 載入,則變異不可見而全數存活)」之警告,但變異實際有效(本輪使用端首輪110項中85項被殺);建議該警告改為檢查`test`與`test/tools`之合併內容,或提供旗標關閉 | 本輪使用端與伺服端變異檢查之起跑訊息(各次輸出夾之`run.json`同批log) |
