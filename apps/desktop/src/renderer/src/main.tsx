import { createRoot } from 'react-dom/client'
import './style.css'
import { Workspace } from './chat/Workspace'

createRoot(document.getElementById('root')!).render(<Workspace />)
