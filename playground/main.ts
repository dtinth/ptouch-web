import '../test-bench/style.css'
import './style.css'
import { startPlayground } from './playground.ts'

startPlayground(document.querySelector<HTMLElement>('#playground')!)
