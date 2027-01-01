import { cache_dir } from '../paths/index.ts'
import path from 'node:path'

export const mem = <T>(cb: () => Promise<T>) => {
  let v: any
  return async (): Promise<T> => {
    if (!v) v = cb()
    return v
  }
}

export class FileCache {
  VERSION = 1
  app: string

  private constructor(app: string) {
    this.app = app
  }

  static for(app: string): FileCache {
    return new FileCache(app)
  }

  item<T>(ttl: number, key: string, cb: () => Promise<T>) {
    const file = JsonFile.at<T>(this.path(`${key}.json`))
    return async (p?: { refresh?: boolean; stail?: boolean }): Promise<T> => {
      let data = await file.read()
      let value = data?.value
      if (data && p?.stail) return data.value
      if (!value || p?.refresh || data?.expired) value = await file.write(await cb(), { ttl })
      return value
    }
  }

  file<T>(key: string): JsonFile<T> {
    return JsonFile.at(this.path(`${key}.json`))
  }

  private path(file: string) {
    return path.join(cache_dir(this.app), `v${this.VERSION}`, file)
  }
}

export class JsonFile<T = any> {
  path: string
  private file: Bun.BunFile

  private constructor(pth: string) {
    this.path = pth
    this.file = Bun.file(this.path)
  }

  static at<T>(pth: string): JsonFile<T> {
    return new JsonFile(pth)
  }

  async read(): Promise<JsonFileData<T> | null> {
    return this.file
      .json()
      .then((x) => (x ? new JsonFileData(this, x) : null))
      .catch(() => null)
  }

  async write(value: T, opts?: { ttl?: number }): Promise<T> {
    return this.file.write(JSON.stringify({ ...opts, value, time: Date.now() })).then(() => value)
  }
}

class JsonFileData<T> {
  // @ts-ignore
  private file: JsonFile<T>
  private data: { value: T; ttl?: number; time: number }

  constructor(file: JsonFile<T>, data: { value: T; ttl?: number; time: number }) {
    this.file = file
    this.data = data
  }

  get value(): T {
    return this.data.value
  }

  get expired(): boolean {
    if (!this.data.ttl) return false
    return this.data.time + this.data.ttl < Date.now()
  }
}
