export type InputSourceKind = 'history' | 'reference' | 'system' | 'tools' | 'draft'
export interface InputSource {
  id: string; kind: InputSourceKind; title: string; origin: string; position: string; tokens: number; content: string; toolDefinition?: true; activation?: string
}

export type RequestLocation = {
  path: (string | number)[]
  range?: { start: number; end: number }
}
export type RequestSource = Pick<InputSource, 'id' | 'title' | 'origin' | 'activation'> & { kind: Exclude<InputSourceKind, 'draft'>; locations: RequestLocation[] }
export interface RequestSnapshot { sequence: number; payloadJson: string; sources: RequestSource[] | null }
