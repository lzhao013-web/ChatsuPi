import { describe, expect, it } from 'vitest'
import workflow from '../../../../../doc/guides/workflows/qwen-image-2.1-turbo.json'
import { imageSizes, imageRatio, type ImagePreset } from '@chatsupi/core/illustration'
import { prepareWorkflow } from './comfy'

const preset: Extract<ImagePreset,{service:'comfy'}> = { service:'comfy', id:crypto.randomUUID(), name:'Turbo', port:8188, workflow:JSON.stringify(workflow), outputNode:'14', ratio:'1:1' }
describe.each(imageRatio.options)('Qwen Turbo %s', ratio => {
  it.each([0,1,2,3,4])('接受 %i 张参考图并按选择顺序连接，不保留未使用的槽', count => {
    const { wf, slots } = prepareWorkflow(preset,{ prompt:'%image4?%', negative:'水印', ratio, references:Array.from({length:count},()=>crypto.randomUUID()) })
    expect(wf['5'].inputs).toMatchObject({width:imageSizes[ratio][0],height:imageSizes[ratio][1]})
    expect(slots).toHaveLength(count)
    slots.forEach(s => { s.inputs[s.key] = `upload-${s.index}.png` })
    const encoder = wf['4'].inputs
    expect(Object.keys(encoder).filter(k=>k.startsWith('images.'))).toHaveLength(count)
    expect(Object.values(wf).filter(n=>n.class_type==='LoadImage')).toHaveLength(count)
    for(let i=0;i<count;i++) {
      const [id, output] = encoder[`images.image_${i+1}`] as [string,number]
      expect(wf[id].inputs.image).toBe(`upload-${i}.png`); expect(output).toBe(0)
    }
    expect(encoder).toMatchObject({prompt:'%image4?%',vae:['3',0]})
  })
})
it('模板默认正方形，超过四张时报出实际数量', () => {
  const input = { prompt:'默认画幅',negative:'',references:[] }
  expect(prepareWorkflow(preset,input).wf['5'].inputs.width).toBe(1024)
  expect(()=>prepareWorkflow(preset,{...input,references:Array(5).fill(preset.id)})).toThrow('0–4 张，本次选择了 5 张')
})
