import { createApp } from 'vue'

import App from './App.vue'
import router from './router'
import { installLabDeskBridge } from './migration/bridge'
import './styles/global.css'

// 迁移协同调试/验收桥：暴露确定性的报告签发与归档领取入口（见 src/migration/bridge.ts）。
installLabDeskBridge()

const app = createApp(App)
app.use(router)
app.mount('#app')
