import type Database from 'better-sqlite3'
import type { ChatMessage, ResultTarget } from '../contracts/chat'
import type { RunStep, ToolCallRecord, ToolGroup } from '../contracts/tools'

/** 归属只从模型消息及替换目标恢复，不使用可编辑的工具上下文位置。 */
export function migrateExecutions(db: Database.Database): void {
  db.exec(`ALTER TABLE chat_runs ADD COLUMN reply_id TEXT;
    ALTER TABLE chat_runs ADD COLUMN output_message_id TEXT;
    ALTER TABLE chat_runs ADD COLUMN after_message_id TEXT;
    CREATE TABLE run_steps (run_id TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE, sequence INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY(run_id, sequence));`)
  const sessions = db.prepare('SELECT id, messages_json FROM sessions').all() as { id: string; messages_json: string }[]
  for (const session of sessions) {
    const runs = db.prepare('SELECT id, status, result_json, input_json FROM chat_runs WHERE session_id = ? ORDER BY rowid').all(session.id) as { id: string; status: string; result_json: string; input_json: string }[]
    const current: ChatMessage[] = JSON.parse(session.messages_json)
    const owners = new Map<string, Set<string>>()
    const remember = (messages: ChatMessage[]) => {
      for (const message of messages) if (message.author === 'model' && message.runId) {
        const ids = owners.get(message.runId) ?? new Set<string>()
        ids.add(message.id); owners.set(message.runId, ids)
      }
    }
    remember(current)
    const anchors = new Map(runs.map((run) => {
      const input = JSON.parse(run.input_json) as { session?: { messages: ChatMessage[] } }
      const messages = input.session?.messages ?? []
      remember(messages)
      return [run.id, messages.at(-1)?.id ?? null]
    }))
    for (const run of runs) {
      const result: ResultTarget = JSON.parse(run.result_json)
      const candidates = owners.get(run.id)
      const output = result.kind === 'replace' && run.status === 'succeeded' ? result.messageId : candidates?.size === 1 ? [...candidates][0] : null
      const reply = result.kind === 'replace' ? result.messageId : output
      const after = anchors.get(run.id) ?? current.find((message) => message.author === 'user' && message.runId === run.id)?.id ?? null
      db.prepare('UPDATE chat_runs SET reply_id=?, output_message_id=?, after_message_id=? WHERE id=?').run(reply, output, after, run.id)
    }
  }
  const steps = new Map<string, number>(), callSteps = new Map<string, number>()
  const groups = db.prepare('SELECT json FROM tool_groups ORDER BY rowid').all() as { json: string }[]
  for (const row of groups) {
    const group: ToolGroup = JSON.parse(row.json)
    const message = group.messages.find((message) => message.role === 'assistant')
    if (!message || message.role !== 'assistant') continue
    const sequence = (steps.get(group.runId) ?? 0) + 1
    steps.set(group.runId, sequence)
    const step: RunStep = { runId: group.runId, sequence,
      text: message.content.filter((block) => block.type === 'text').map((block) => block.text).join(''),
      toolCallIds: message.content.filter((block) => block.type === 'toolCall').map((block) => block.id) }
    db.prepare('INSERT INTO run_steps VALUES (?, ?, ?)').run(group.runId, sequence, JSON.stringify(step))
    for (const id of step.toolCallIds) callSteps.set(`${group.runId}:${id}`, sequence)
  }
  const calls = db.prepare('SELECT run_id, call_id, json FROM tool_calls').all() as { run_id: string; call_id: string; json: string }[]
  for (const row of calls) {
    const call: ToolCallRecord = JSON.parse(row.json)
    call.step = callSteps.get(`${row.run_id}:${row.call_id}`) ?? null
    db.prepare('UPDATE tool_calls SET json=? WHERE run_id=? AND call_id=?').run(JSON.stringify(call), row.run_id, row.call_id)
  }
}
