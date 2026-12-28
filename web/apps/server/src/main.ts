import { createServer, defaultDataDir } from './server'
import { attachBridge } from './bridge'
const port = Number(process.env.BLUECAFE_PORT || 4874)
const server = await createServer({ port })
server.listen(port, '127.0.0.1', async () => {
  await attachBridge(server, defaultDataDir())
  console.log('BlueCafe listening on 127.0.0.1:' + port)
})
