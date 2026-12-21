import type { ChatState, ActiveRun, ChatCommand, Scene, RunIntent, ContextItem, CustomEntry, Entity, ModuleEntry, ModuleInstance, ModuleMode, Session, SessionSummary, VariableBinding } from '@chatsupi/core/chat-contracts'
import { speechConnection, speechVersion, type SpeechTarget } from '@chatsupi/core/speech'
import { SpeechDialog, type useReplySpeech } from './ReplySpeech'
import type { useChat } from './useChat'
import type { GuideReference } from './ConfigurationGuide'
import { InitialDialog } from './InitialSessions'
import { EntityEditor } from './EntityEditor'
import { EntityLibrary } from './EntityLibrary'
import { DeleteDialog, type DeleteTarget } from './DeleteDialog'
import { CreateEditor, type CreateSource } from './CreateEditor'
import { PresetManager } from './PresetManager'
import { GlobalSettings, type SettingsPage } from './GlobalSettings'
import { SessionSettings } from './SessionSettings'
import type { useSessionVisuals } from './SessionVisuals'
import { SessionTitleEditor } from './SessionTitleEditor'
import { EntryEditor, MessageEditor, type EditableMessage } from './ContentEditors'
import { CustomMacroPanel, type sessionMacroNames } from './CustomMacros'
import { CustomEditor, IncludeEditor } from './CustomEditors'
import { VariableEditor } from './VariableEditor'
import { ToolsEditor } from './Tools'
import { RequestHistory } from './RequestHistory'
import { type enabledWorldBookBinding, WorldBookQuickSwitch } from './SessionWorldBooks'
import { activeDrawing, IllustrationDialog } from './IllustrationDialog'
import { AttachToChat } from './ChatImages'
import { SceneEditor, type SceneEdit } from './SceneEditor'
import type { useComposerDraft } from './useComposerDraft'
import type { WorldBookPreview } from '@chatsupi/core/world-books'

export type Editor =
  | SceneEdit
  | { kind: 'initial'; ownerId: string; sourceId?: string }
  | { kind: 'attach-image'; imageId: string }
  | { kind: 'custom-macros'; session: Session; names: ReturnType<typeof sessionMacroNames> }
  | { kind: 'speech'; target: SpeechTarget }
  | { kind: 'illustration'; messageId: string; sessionId: string }
  | { kind: 'input-preview'; intent: RunIntent; fromUsage?: true }
  | { kind: 'compression'; throughMessageId?: string; advanced?: boolean; fromUsage?: true }
  | { kind: 'create'; initialSource?: CreateSource; scene?: Scene }
  | { kind: 'library'; sceneId?: string }
  | { kind: 'presets'; presetId?: string }
  | { kind: 'entity'; entity: Entity }
  | { kind: 'global'; initialPage?: SettingsPage; showModelConnection?: boolean }
  | { kind: 'session-settings'; openMembers?: true }
  | { kind: 'world-books'; sessionId: string }
  | { kind: 'message'; session: Session; target: EditableMessage | null }
  | { kind: 'entry'; session: Session; entry: ModuleEntry; item: ContextItem }
  | { kind: 'snapshots' }
  | { kind: 'tools' }
  | { kind: 'session-title'; session: SessionSummary }
  | { kind: 'custom'; session: Session; entry: CustomEntry | null; initialMode: ModuleMode }
  | { kind: 'include'; session: Session; instance: ModuleInstance }
  | { kind: 'variable'; session: Session; binding: VariableBinding }
  | { kind: 'delete'; target: DeleteTarget }

export type OpenGuide = (input?: { target?: GuideReference; resumeSessionId?: string; imageId?: string; prompt?: string }) => Promise<void>

interface Props {
  state: ChatState
  editor: Editor
  setEditor: (next: Editor | null) => void
  actions: Pick<ReturnType<typeof useChat>, 'busy' | 'send' | 'refresh'>
  perform: (command: ChatCommand) => Promise<void>
  remove: (command: ChatCommand) => Promise<void>
  choose: (id: string) => void
  openScene: (id: string) => void
  deleteScene: (scene: Scene) => Promise<boolean>
  openGuide: OpenGuide
  replySpeech: Pick<ReturnType<typeof useReplySpeech>, 'clips'>
  draftState: Pick<ReturnType<typeof useComposerDraft>, 'attachImages' | 'composerRef' | 'hasDraft'>
  sessionVisuals: ReturnType<typeof useSessionVisuals>
  worldBooks: ReturnType<typeof enabledWorldBookBinding>
  nextBooks: WorldBookPreview | null
  active?: ActiveRun
}

export function WorkspaceDialogs({ state, editor, setEditor, actions: { busy, send, refresh }, perform, remove,
  choose, openScene, deleteScene, openGuide, replySpeech, draftState, sessionVisuals, worldBooks, nextBooks, active }: Props) {
  const { session, currentEntity: entity } = state
  const { attachImages, composerRef, hasDraft } = draftState
  const bindings = state.preview?.ok ? state.preview.value.bindings : state.preview?.bindings ?? []
  const drawingAuthorId = editor.kind === 'illustration' ? session?.messages.find(m=>m.id===editor.messageId)?.speaker?.id : undefined
  const drawingAuthor = drawingAuthorId ? state.memberViews?.[drawingAuthorId]?.entity ?? state.entities.find(e=>e.id===drawingAuthorId) : entity
  const drawing = drawingAuthor && session ? activeDrawing(drawingAuthor,{...session,context:state.memberViews?.[drawingAuthor.id]?.context ?? session.context}) : undefined
  const speechDestination = speechConnection(state.global.speechService)?.baseUrl
  return <>
    {editor.kind === 'attach-image' && state.selection === 'session' && <AttachToChat state={state} image={editor.imageId} close={() => setEditor(null)} attach={target => {
      if (target === 'guide') { void openGuide({ imageId: editor.imageId }); return }
      attachImages(target, [editor.imageId]); setEditor(null)
      if (target !== session?.id) choose(target)
      requestAnimationFrame(() => composerRef.current?.focus())
    }} />}
    {editor.kind === 'speech' && session?.id === editor.target.sessionId && <SpeechDialog target={editor.target} destination={speechDestination} config={state.global} settings={session.settings}
      replacing={replySpeech.clips.some((clip) => clip.messageId === editor.target.messageId && session.messages.some((message) => message.id === clip.messageId && speechVersion(message) === clip.versionKey))}
      close={() => setEditor(null)} />}
    {editor.kind === 'illustration' && session?.id === editor.sessionId && drawing && drawingAuthor && <IllustrationDialog messageId={editor.messageId} instance={drawing} entity={drawingAuthor} state={state} close={() => setEditor(null)} refresh={refresh} />}
    {(editor.kind==='invite' || editor.kind==='scene-settings' || editor.kind==='new-scene') && <SceneEditor editor={editor} state={state} save={perform} deleteScene={deleteScene} close={()=>setEditor(null)}/>}
    {editor.kind === 'delete' && <DeleteDialog target={editor.target} initialSessions={state.initialSessions} remove={remove} close={() => setEditor(null)} />}
    {editor.kind === 'initial' && <InitialDialog ownerId={editor.ownerId} sourceId={editor.sourceId} state={state} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'session-title' && <SessionTitleEditor session={editor.session} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'library' && <EntityLibrary state={state} initialScene={editor.sceneId} save={perform} remove={remove} close={() => setEditor(null)} openScene={openScene}
      openSession={id => { setEditor(null); choose(id) }} guide={openGuide} />}
    {editor.kind === 'create' && <CreateEditor scene={editor.scene} state={state} initialSource={editor.initialSource} close={() => setEditor(null)} create={perform} save={perform} />}
    {editor.kind === 'presets' && <PresetManager state={state} initialPresetId={editor.presetId} guide={p => void openGuide({ target: { kind: 'preset', id: p.id, label: p.name } })} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'entity' && <EntityEditor entity={editor.entity} state={state} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'global' && <GlobalSettings state={state} save={perform} close={() => setEditor(null)} initialPage={editor.initialPage} showModelConnection={editor.showModelConnection} />}
    {editor.kind === 'custom-macros' && editor.session.id === session?.id && <CustomMacroPanel session={editor.session} names={editor.names} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'session-settings' && state.selection === 'session' && <SessionSettings key={state.session.id} state={state} sessionVisuals={sessionVisuals} openMembers={editor.openMembers} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'world-books' && session?.id === editor.sessionId && worldBooks &&
      <WorldBookQuickSwitch session={session} binding={worldBooks} books={state.global.worldBooks ?? []} nextActivity={nextBooks}
        activeBooks={active?.worldBooks} includesDraft={hasDraft} save={perform} close={() => setEditor(null)}
        openLibrary={() => setEditor({ kind: 'global', initialPage: `module:${worldBooks.moduleId}` })} />}
    {editor.kind === 'message' && <MessageEditor session={editor.session} target={editor.target} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'entry' && <EntryEditor randomSources={state.global.randomSources} session={editor.session} entry={editor.entry} item={editor.item} bindings={bindings} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'custom' && <CustomEditor randomSources={state.global.randomSources} session={editor.session} entry={editor.entry} initialMode={editor.initialMode} bindings={bindings} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'include' && <IncludeEditor session={editor.session} instance={editor.instance} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'variable' && <VariableEditor session={editor.session} binding={editor.binding} save={perform} close={() => setEditor(null)} />}
    {editor.kind === 'tools' && session && <ToolsEditor state={state} send={send} busy={busy} close={() => setEditor(null)} openSessionSettings={() => setEditor({ kind: 'session-settings' })} openGlobalSettings={(initialPage) => setEditor({ kind: 'global', initialPage })} />}
    {editor.kind === 'snapshots' && state.selection === 'session' && <RequestHistory key={state.session.id} state={state} close={() => setEditor(null)} />}
  </>
}
