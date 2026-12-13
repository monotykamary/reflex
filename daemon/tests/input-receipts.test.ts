import {expect,test} from 'bun:test'
import {InputReceipts} from '../src/input-receipts.ts'

test('input is ordered, bounded, scoped to a pane and never dispatched twice',async()=>{
  const receipt=new InputReceipts('pane')
  const log:number[]=[]
  const submit=(n:number)=>receipt.submit(n,8,async()=>{
    if (n===1) await Bun.sleep(5)
    log.push(n)
  })
  expect(submit(3)).toBeNull()
  await Promise.all([submit(1),submit(1),submit(2)])
  expect(log).toEqual([1,2])
  expect(await InputReceipts.check(receipt.token,'other')).toBeNull()
  expect(receipt.submit(3,2**21,async()=>{})).toBeNull()
  expect(await InputReceipts.check(receipt.token,'pane')).toBe(2)
  expect(submit(3)).toBeNull()
})

test('uncertain dispatch cannot let a following command overtake it',async()=>{
  const receipt=new InputReceipts('pane')
  let sent=false
  const first=receipt.submit(1,1,async()=>{throw Error('lost')})
  const next=receipt.submit(2,1,async()=>{sent=true})
  await Promise.all([first,next])
  expect(sent).toBe(false)
  expect(await InputReceipts.check(receipt.token,'pane')).toBe(0)
})
