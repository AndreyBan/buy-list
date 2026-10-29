import { createServer, type Server } from 'node:http'

export interface StubRequest {
  method: string
  path: string
  headers: Record<string, string | string[] | undefined>
  body: unknown
}

export interface StubN8n {
  url: string
  requests: StubRequest[]
  /** Polls until `n` requests were received (PocketBase may call out from a background goroutine). */
  waitForRequests(n: number, timeoutMs?: number): Promise<StubRequest[]>
  stop(): Promise<void>
}

/** Local http server standing in for n8n: records every request and answers 200 {}. */
export async function startStubN8n(): Promise<StubN8n> {
  const requests: StubRequest[] = []
  const server: Server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      let body: unknown = raw
      try {
        body = JSON.parse(raw)
      } catch {
        /* keep raw */
      }
      requests.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    async waitForRequests(n, timeoutMs = 10_000) {
      const deadline = Date.now() + timeoutMs
      while (requests.length < n && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
      return requests
    },
    stop: () => new Promise<void>((r) => server.close(() => r())),
  }
}
