import {test,expect} from '@playwright/test'
test('actual AudioWorklet, UI, history and session recovery',async({page})=>{
 test.setTimeout(45000)
 let pcmReceived=false
 const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message))
 await page.addInitScript(({normalSink})=>{
 const NativeAudioContext=window.AudioContext
 window.AudioContext=class extends NativeAudioContext{constructor(options?:AudioContextOptions){super(normalSink?options:{...options,sinkId:{type:'none'}} as AudioContextOptions)}}
 navigator.mediaDevices.getUserMedia=async()=>{throw new Error('hardware disabled in smoke test')}
 navigator.mediaDevices.getDisplayMedia=async()=>{
  const context=new AudioContext({sampleRate:48000}),source=context.createOscillator(),destination=context.createMediaStreamDestination()
  source.connect(destination);source.start();await context.resume()
  const track=destination.stream.getAudioTracks()[0],stop=track.stop.bind(track)
  track.stop=()=>{source.stop();void context.close();stop()}
  return destination.stream
 }
},{normalSink:process.env.JIDO_TEST_NORMAL_SINK==='1'})
 await page.routeWebSocket('**/api/socket',ws=>{
  ws.onMessage(raw=>{
   const cmd=JSON.parse(String(raw))
   if(cmd.type==='start'){
    ws.send(JSON.stringify({type:'ready',id:cmd.id}))
    ws.send(JSON.stringify({type:'segment',id:cmd.id,segment:{id:'synthetic-one',speaker:'me',lang:'ja',text:'明日、試験を行います。',translations:{en:'We will test tomorrow.'},isFinal:true,startMs:0}}))
   }
   if(cmd.type==='audio')pcmReceived=true
   if(cmd.type==='finish')ws.send(JSON.stringify({type:'done',id:cmd.id}))
   if(cmd.type==='write'){
    ws.send(JSON.stringify({type:'text',id:cmd.id,text:'The browser prototype is ready.'}));ws.send(JSON.stringify({type:'done',id:cmd.id}))
   }
   if(cmd.type==='minutes'){ws.send(JSON.stringify({type:'text',id:cmd.id,text:'# 議事録\n明日、試験を行う。'}));ws.send(JSON.stringify({type:'done',id:cmd.id}))}
  })
 })
 await page.goto('/?solo=1')
 await expect(page.getByRole('heading',{name:'同時通訳'})).toBeVisible()
 await page.getByLabel('OpenAI APIキー',{exact:true}).fill('sk-test-key-never-sent-to-a-provider')
 await page.getByRole('button',{name:'接続する',exact:true}).click()
 await expect(page.getByRole('button',{name:'切断',exact:true})).toBeVisible()
 await expect(page.getByLabel('自分の言語')).toHaveValue('ja')
 await page.getByRole('button',{name:'相手の字幕を開始',exact:true}).click()
 await expect.poll(()=>pcmReceived,{timeout:22000}).toBe(true)
 await page.getByRole('button',{name:'字幕を終了',exact:true}).click()
 await expect(page.getByText('完了',{exact:true})).toBeVisible()
 await page.getByRole('textbox',{name:'翻訳・整形する文章'}).fill('ブラウザ版を試験します')
 await page.getByRole('button',{name:'翻訳・整形',exact:true}).click()
 await expect(page.getByText('The browser prototype is ready.')).toBeVisible()
 await expect(page.getByText('明日、試験を行います。',{exact:true})).toBeVisible()
 await page.getByRole('button',{name:'議事録を作成',exact:true}).click()
 await expect(page.getByText('# 議事録\n明日、試験を行う。',{exact:true})).toBeVisible()
 await expect(page.getByText('1件',{exact:true})).toBeVisible()
 const downloaded=page.waitForEvent('download');await page.locator('.browser-minutes').getByRole('button',{name:'書き出す',exact:true}).click();expect((await downloaded).suggestedFilename()).toBe('minutes.md')
 await page.screenshot({path:'verification/browser-smoke.png',fullPage:true})
 await page.reload()
 await expect(page.getByText('1件',{exact:true})).toBeVisible()
 await page.locator('.browser-history').getByRole('button').filter({hasText:'1件'}).click()
 await expect(page.getByText('明日、試験を行います。',{exact:true})).toBeVisible()
 await page.getByRole('button',{name:'既存の接続を復元',exact:true}).click()
 await expect(page.getByRole('button',{name:'切断',exact:true})).toBeVisible()
 await page.route('**/api/session',route=>route.request().method()==='DELETE'?route.fulfill({status:503,body:'{}'}):route.continue())
 await page.getByRole('button',{name:'切断',exact:true}).click()
 await expect(page.getByRole('button',{name:'切断を再試行',exact:true})).toBeVisible()
 await page.unroute('**/api/session')
 await page.getByRole('button',{name:'切断を再試行',exact:true}).click()
 await expect(page.getByRole('button',{name:'切断を再試行',exact:true})).toHaveCount(0)
 expect((await page.request.get('/api/session')).status()).toBe(401)
 page.once('dialog',dialog=>dialog.accept())
 await page.getByRole('button',{name:'履歴を削除',exact:true}).click()
 await expect(page.getByText('1件',{exact:true})).toHaveCount(0)
 await page.reload()
 await expect(page.getByText('1件',{exact:true})).toHaveCount(0)
 expect(errors).toEqual([])
})
