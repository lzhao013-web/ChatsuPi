import type { ChatState, ChatCommand, Scene, RunIntent, ContextItem, CustomEntry, ModuleEntry, ModuleInstance, ModuleMode, Session, SessionSummary, VariableBinding } from '@chatsupi/core/chat-contracts'
import { speechVersion, type SpeechTarget } from '@chatsupi/core/speech'
import { SpeechDialog, type useReplySpeech } from './ReplySpeech'
import type { useChat } from './useChat'
import type { GuideReference } from './ConfigurationGuide'
import { InitialDialog } from './InitialSessions'
import { SettingsWorkspace } from './SettingsWorkspace'
import { EntityLibrary } from './EntityLibrary'
import { DeleteDialog, type DeleteTarget } from './DeleteDialog'
import { CreateEditor, type CreateSource, type EntityDraft } from './CreateEditor'
import { OfficialResources } from './OfficialResources'
import type { PracticeOptions } from './practice-guide'
import { PresetManager } from './PresetManager'
import { moduleSources, type SettingsTarget } from './settings-targets'
import type { useSessionVisuals } from './SessionVisuals'
import { SessionTitleEditor } from './SessionTitleEditor'
import { EntryEditor, MessageEditor, type EditableMessage } from './ContentEditors'
import { CustomEditor, IncludeEditor } from './CustomEditors'
import { VariableEditor } from './VariableEditor'
import { ToolsEditor } from './Tools'
import { RequestHistory } from './RequestHistory'
import { activeDrawing, IllustrationDialog } from './IllustrationDialog'
import { AttachToChat } from './ChatImages'
import { InviteMembers } from './SceneEditor'
import { ComposerImages, type useComposerDraft } from './useComposerDraft'
import type { WorldBookPreview } from '@chatsupi/core/world-books'

export type Editor =
  | SettingsTarget
  | { kind: 'invite'; session: Session }
  | { kind: 'initial'; ownerId: string }
  | { kind: 'attach-image'; imageId: string }
  | { kind: 'speech'; target: SpeechTarget }
  | { kind: 'illustration'; messageId: string; sessionId: string }
  | { kind: 'input-preview'; intent: RunIntent; fromUsage?: true }
  | { kind: 'compression'; throughMessageId?: string; archiveId?: string; fromUsage?: true }
  | { kind: 'create'; initialSource?: CreateSource; scene?: Scene; initialDraft?: EntityDraft; initialModelId?: string }
  | { kind: 'official'; initialModelId?: string }
  | { kind: 'library'; sceneId?: string }
  | { kind: 'presets'; presetId?: string }
  | { kind: 'message'; session: Session; target: EditableMessage | null }
  | { kind: 'entry'; session: Session; entry: ModuleEntry; item: ContextItem }
  | { kind: 'snapshots' }
  | { kind: 'tools' }
  | { kind: 'session-title'; session: SessionSummary }
  | { kind: 'custom'; session: Session; entry: CustomEntry | null; initialMode: ModuleMode }
  | { kind: 'include'; session: Session; instance: ModuleInstance }
  | { kind: 'variable'; session: Session; binding: VariableBinding }
  | { kind: 'delete'; target: DeleteTarget }

export type OpenGuide = (input?: { target?: GuideReference; resumeSessionId?: string; imageId?: string; prompt?: string; modelProfileId?: string }) => Promise<void>

export type OpenPractice = (options?: PracticeOptions) => Promise<void>

interface Props {
  state: ChatState
  editor: Editor
  setEditor: (next: Editor | null) => void
  actions: Pick<ReturnType<typeof useChat>, 'busy' | 'send'>
  perform: (command: ChatCommand) => Promise<void>
  remove: (command: ChatCommand) => Promise<void>
  choose: (id: string) => void
  openScene: (id: string) => void
  deleteScene: (scene: Scene) => Promise<boolean>
  openGuide: OpenGuide
  openPractice: OpenPractice
  replySpeech: Pick<ReturnType<typeof useReplySpeech>, 'clips'>
  draftState: Pick<ReturnType<typeof useComposerDraft>, 'draftImages' | 'attachImages' | 'composerRef' | 'hasDraft'>
  sessionVisuals: ReturnType<typeof useSessionVisuals>
  nextBooks: WorldBookPreview | null
}

export function WorkspaceDialogs({ state, editor, setEditor, actions: { busy, send }, perform, remove,
  choose, openScene, deleteScene, openGuide, openPractice, replySpeech, draftState, sessionVisuals, nextBooks }: Props) {
  const { session, currentEntity: entity } = state
  const { attachImages, composerRef, hasDraft } = draftState
  const bindings = state.preview?.ok ? state.preview.value.bindings : state.preview?.bindings ?? []
  const mediaMessage = editor.kind === 'illustration' ? editor.messageId : editor.kind === 'speech' ? editor.target.messageId : undefined
  const authorId = mediaMessage && session?.messages.find(m => m.id === mediaMessage)?.speaker?.id
  const author = authorId ? state.memberViews?.[authorId]?.entity ?? state.entities.find(e => e.id === authorId) : entity
  const drawing = editor.kind === 'illustration' && author && session ? activeDrawing(author, { ...session, context: state.memberViews?.[author.id]?.context ?? session.context }) : undefined
  const sources = mediaMessage && state.selection === 'session' && author ? moduleSources(state, state.scenes.find(s => s.id === session?.scene?.id), author.id) : undefined
  return <ComposerImages.Provider value={draftState.draftImages()}>
    {editor.kind === 'attach-image' && state.selection === 'session' && <AttachToChat state={state} image={editor.imageId} close={() => setEditor(null)} attach={target => {
      if (target === 'guide') { void openGuide({ imageId: editor.imageId }); return }
      attachImages(target, [editor.imageId]); setEditor(null)
      if (target !== session?.id) choose(target)
      requestAnimationFrame(() => composerRef.current?.focus())
    }} />}
    {editor.kind === 'speech' && session?.id === editor.target.sessionId && <SpeechDialog target={editor.target} config={state.global} settings={session.settings}
      source={sources?.get(editor.target.instanceId)} openSettings={setEditor}
      replacing={replySpeech.clips.some((clip) => clip.messageId === editor.target.messageId && session.messages.some((message) => message.id === clip.messageId && speechVersion(message) === clip.versionKey))}
      close={() => setEditor(null)} />}
    {editor.kind === 'illustration' && session?.id === editor.sessionId && drawing && author && <IllustrationDialog source={sources?.get(drawing.instanceId)} openSettings={setEditor}
      messageId={editor.messageId} instance={drawing} entity={author} state={state} close={() => setEditor(null)} />}
    {editor.kind === 'invite' && <InviteMembers session={editor.session} state={state} save={perform} close={() => setEditor(null)} />}
    {(editor.kind === 'entity' || editor.kind === 'global' || editor.kind === 'session-settings' || editor.kind === 'scene-settings' || editor.kind === 'new-scene') && <SettingsWorkspace initial={editor} state={state} save={perform}
      remove={remove} deleteScene={deleteScene} sessionVisuals={sessionVisuals} nextBooks={nextBooks} hasDraft={hasDraft} close={() => setEditor(null)} />}
    {editor.kind === 'delete' && <DeleteDialog target={editor.target} initialSessions={state.initialSessions} remove={remove} close={() => setEditor(null)} />}
    {editor.kind === 'initial' && <InitialDialog ownerId={editor.ownerId} state={state} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'session-title' && <SessionTitleEditor session={editor.session} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'library' && <EntityLibrary state={state} initialScene={editor.sceneId} save={perform} remove={remove} close={() => setEditor(null)} openScene={openScene}
      openSession={id => { setEditor(null); choose(id) }} guide={openGuide} />}
    {editor.kind === 'official' && <OfficialResources state={state} save={perform} close={() => setEditor(null)} initialModelId={editor.initialModelId}
      openGuide={() => openGuide({ modelProfileId: editor.initialModelId })} openPractice={() => openPractice({ modelProfileId: editor.initialModelId })}
      openEntity={initialDraft => setEditor({ kind: 'create', initialDraft, initialModelId: editor.initialModelId })} />}
    {editor.kind === 'create' && <CreateEditor scene={editor.scene} state={state} initialModelId={editor.initialModelId} initialDraft={editor.initialDraft} initialSource={editor.initialSource} close={() => setEditor(null)} create={perform} save={perform} />}
    {editor.kind === 'presets' && <PresetManager state={state} initialPresetId={editor.presetId} guide={p => void openGuide({ target: { kind: 'preset', id: p.id, label: p.name } })} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'message' && <MessageEditor session={editor.session} target={editor.target} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'entry' && <EntryEditor randomSources={state.global.randomSources} session={editor.session} entry={editor.entry} item={editor.item} bindings={bindings} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'custom' && <CustomEditor randomSources={state.global.randomSources} session={editor.session} entry={editor.entry} initialMode={editor.initialMode} bindings={bindings} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'include' && <IncludeEditor session={editor.session} instance={editor.instance} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'variable' && <VariableEditor session={editor.session} binding={editor.binding} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'tools' && state.selection === 'session' && <ToolsEditor openSettings={setEditor} state={state} send={send} busy={busy} close={() => setEditor(null)} openSessionSettings={() => setEditor({ kind: 'session-settings', page: 'context', focus: 'directory' })} openGlobalSettings={(initialPage) => setEditor({ kind: 'global', initialPage })} />}
    {editor.kind === 'snapshots' && state.selection === 'session' && <RequestHistory key={state.session.id} state={state} close={() => setEditor(null)} />}
  </ComposerImages.Provider>
}
