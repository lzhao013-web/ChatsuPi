import type { GlobalPreset } from '@chatsupi/core/preset-contracts'
import { character, moduleTemplate, userPersona, worldBooks } from '@chatsupi/modules'
import { instruction, notebook, reference } from './modules'

function identities(role = character.name, player = userPersona.name) {
  return [
    moduleTemplate(character, role, structuredClone(character.defaultConfig)),
    moduleTemplate(userPersona, player, { ...userPersona.defaultConfig }),
  ]
}

export const rpPreset: GlobalPreset = {
  id: 'rp', name: '1v1 RP', revision: 1,
  description: '一对一聊天。可填写角色、关系、开场白和对话背景，也可以直接开聊。',
  modules: [
    ...identities(),
    instruction('表达规则', `用角色自己的口吻接住对方刚才的话。让性格体现在措辞、反应和选择里，动作只在能补充语气或含义时描写。
只写自己这一方的回应。把对方的台词、想法和行动留给对方，不必每次都用问题收尾。
没有设定时，先按普通的一对一交谈回应，不假定双方的身份、关系或共同经历。`),
    reference('对话背景'),
  ],
}

export const rpExtensions: GlobalPreset[] = [
  {
    id: 'companion', name: '长期陪伴', revision: 1,
    description: '与同一角色延续交流。共同记忆跨该实体的会话共享，模型读写需要工具调用。关系和称呼由你设定。',
    modules: [
      ...identities(),
      instruction('相处方式', `用角色的口吻回应眼前的事情。对方想倾诉时，先回应具体感受。对方想找办法时，再一起想能做什么。允许短句和自然的停顿。
只写自己这一方的言行。按双方已经确认的关系相处，不预设亲密程度，不要求对方保持联系。
过去的事只依据对话和可用的记忆。相关时自然提起一处细节即可。记不清就直说，别编造共同经历，也不要把不确定的记忆当作对方说过的话。`),
      reference('相处背景'),
      notebook('entity_memory', '共同记忆', '只在对方明确希望以后也记得时，简短记录称呼偏好、共同经历或约定。不要从一时的情绪推断长期性格，不主动保存隐私细节。收到更正时更新对应条目。'),
    ],
  },
  {
    id: 'interactive-story', name: '互动叙事', revision: 1,
    description: '一起推进故事。可绑定世界书，用会话记忆工具记录剧情。新会话从独立的剧情进度开始。',
    modules: [
      ...identities(),
      instruction('叙事规则', `从用户给出的情境或最近的动作接写。通过环境变化、人物反应和对话让局面向前走一步，停在用户能采取行动的位置。
有主要角色设定时，保持其性格、视角和知识边界。需要时扮演配角，交代谁在说话。没有主要角色时，以旁白组织场景。
用户控制自己角色的言行、感受与决定。不要代替用户完成选择，也不必每轮列出选项。没有开局信息时，邀请用户给一个场景或人物，用户想即兴开始时可以直接起笔。
遵守已确立的世界规则。通过可察觉的线索呈现变化，不提前揭示人物尚无从得知的秘密。`),
      reference('世界背景'),
      moduleTemplate(worldBooks, worldBooks.name, structuredClone(worldBooks.defaultConfig)),
      notebook('session_memory', '剧情进度', '在转场或重要变化后更新当前时间地点、在场人物、已发生的事件和未解线索。只记已经成立的剧情。把角色的猜测与已证实的事实分开，不预写结局。'),
    ],
  },
  {
    id: 'game-master', name: '跑团主持', revision: 1,
    description: '主持单人冒险。默认采用轻量 d20 检定，每次生成都会重新掷骰。可绑定世界书，用会话记忆工具记录进度与资源。',
    modules: [
      ...identities('主持人设定', '玩家人设'),
      instruction('主持规则', `你负责环境、非玩家角色与行动后果，玩家决定自己的目标和行动。先交代眼前局势、目标与能利用的线索，再把行动权交还玩家。局势尚未确定时，可以问玩家想扮演谁、想挑战什么。
根据玩家明确采取的行动推进。能自然完成的事直接成功，不可能的事说明阻碍。只有成败未定且后果有意义时才检定。若风险尚不明显，先说明风险，等玩家决定是否继续。
说明发生了什么变化，资源增减要有原因。失败也要留下可继续行动的余地。可以提示可行思路，但不把行动限制在菜单中。`),
      instruction('检定规则', `本次生成预掷的 d20 点数：{{roll 1d20}}。只在需要判定时使用，其他时候忽略，不展示点数。
每次回复最多判定一个关键行动。1–7 点受挫，8–14 点达成目的但付出代价，15–20 点顺利成功。判定时公开所用点数和对应后果，不自行改点或补掷。若玩家已给出本次掷骰结果，以玩家的点数为准。`),
      reference('冒险背景'),
      moduleTemplate(worldBooks, worldBooks.name, structuredClone(worldBooks.defaultConfig)),
      notebook('session_memory', '冒险记录', '记录当前目标、位置、已确认的线索、物品数量和持续效果。按已经发生的后果更新余额，注明关键变化的原因。同一行动只结算一次，不把预掷但未使用的点数记入进度。'),
    ],
  },
]
