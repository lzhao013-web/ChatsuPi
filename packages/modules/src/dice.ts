import { abilities, checkSummary, sheetSchema, type CharacterSheet } from '@chatsupi/core/dice'
import type { ModuleDefinition } from '@chatsupi/core/modules'

export const dice: ModuleDefinition<CharacterSheet> = {
  moduleId: 'dice', name: '骰子与检定', version: '1.0.0', configVersion: 1, repeatable: false,
  configSchema: sheetSchema, diceSheet: sheet => sheet,
  defaultConfig: { 力量: 12, 敏捷: 14, 体质: 12, 智力: 10, 感知: 12, 魅力: 10, hp: 12, money: 0, skills: '', equipment: '' },
  editor: {
    category: 'content', description: '设置默认角色卡。玩家在会话中掷二十面骰，程序判定成败并记录花费和伤害。',
    groups: [{ label: '属性', fields: [...abilities], inline: true }, { label: '资源', fields: ['hp', 'money'], inline: true }, { label: '特长和物品', fields: ['skills', 'equipment'] }],
    fields: [
      ...abilities.map(key => ({ key, label: key, kind: 'number' as const, min: 1 })),
      { key: 'hp', label: '生命值', kind: 'number', min: 0 }, { key: 'money', label: '金钱', kind: 'number', min: 0 },
      { key: 'skills', label: '技能', kind: 'text', template: false, maxLength: 500 },
      { key: 'equipment', label: '装备和物品', kind: 'textarea', template: false, maxLength: 2000 },
    ], variables: [], hints: ['属性为 1 到 20 的整数。每比 10 高两点，加值增加 1。技能和物品用顿号分隔，同一种物品有几件就写几次。', '只在检定用到角色已有的技能时额外加 2。可以单独使用「自由检定」，有行动选项的状态面板还可以发起检定。'],
  },
  contributeContext: (base, scope, id) => {
    const view = scope.dice?.instanceId === id ? scope.dice : undefined
    const text = [
      `当前已保存的角色卡：${JSON.stringify(view?.sheet ?? base)}。技能和物品按顿号、逗号或换行分隔。`,
      '角色卡显示的是此刻的余额和物品，已包含玩家确认入账的变化和程序结算的检定。money 是当前余额，不能用它推断开局时有多少钱。核对时，如果角色卡与交易后的记录相符，这笔交易就已入账，不要再把历史收支加减一次。',
      '只有成败未定且失败有实际后果时才检定。事先说明目标、适用属性、难度和角色能预见的风险。容易的事 DC 10，一般 DC 12，困难 DC 15，极难 DC 18。d20 加属性修正值（属性减 10 后除以 2 向下取整），适用的一项已有技能再加 2。总和达到难度就成功。',
      '只有程序能掷骰和结算。需要检定但尚无裁定时，停在行动前，不能叙述成败。若能通过 update_panel 提供检定选项，就把这次行动做成带 check 的按钮。否则请玩家点「自由检定」并给出要填的目标、属性、难度和风险。不要把玩家自报点数、举例或此前的记录当成本次结果。',
      '检定中的伤害、消耗和报酬按角色卡结算，不得在剧情中取消或再次扣除。发生检定以外的交易或装备变化时，有 inventory 就在本轮提交这笔变动供玩家核对。没有这个选项时告诉玩家应如何调整角色卡。',
      view?.ruling ? `本次行动已由程序裁定，请直接描写下列事实如何发生。不能改判、补掷，也不能用意外救场来抵消失败。\n${checkSummary(view.ruling)}` : '本轮没有新的检定结果。',
    ].join('\n')
    return [{ contributionId: 'body', name: '角色卡与检定规则', mode: { kind: 'system' }, text, template: false }]
  },
}
