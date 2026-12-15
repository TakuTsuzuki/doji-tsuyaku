import ReactDOM from 'react-dom/client'
import {App} from './App'
import {RoomApp} from './RoomApp'
import {ErrorBoundary} from '../components/ErrorBoundary'
import {UiLanguageProvider} from '../language/UiLanguageProvider'
import '../style.css'
import './style.css'
ReactDOM.createRoot(document.getElementById('root')!).render(<ErrorBoundary label="ブラウザ版" language="ja" onRecover={()=>location.reload()}><UiLanguageProvider>{new URLSearchParams(location.search).has('solo')?<App/>:<RoomApp/>}</UiLanguageProvider></ErrorBoundary>)
