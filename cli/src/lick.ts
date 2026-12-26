#!/usr/bin/env -S bun --config=/dev/null
import { runLick } from './loader/index.ts'

process.exit(await runLick(process.argv.slice(2), { modules: { '@lickle/cli': () => import('./index.ts') } }))
