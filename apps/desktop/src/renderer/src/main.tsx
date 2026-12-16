import { createRoot } from 'react-dom/client'
import './style.css'
import { Workspace } from './chat/Workspace'
import { detectDesktopPlatform } from './lib/shortcuts'

const root = document.documentElement
root.dataset.platform = detectDesktopPlatform()
if (window.chatsupiDesktop?.integratedTitlebar) {
  root.dataset.titlebar = 'integrated'
}

createRoot(document.getElementById('root')!).render(<Workspace />)
