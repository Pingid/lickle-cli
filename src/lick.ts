#!/usr/bin/env -S bun --config=/dev/null
import { runLick } from './loader/index.ts'
import { modules } from './modules.ts'

runLick(process.argv.slice(2), { modules }).then((exitCode) => process.exit(exitCode))
