import { parentPort, workerData } from 'node:worker_threads'
import { readStudioInstalledAssets } from './studio-installed-assets.js'

parentPort?.postMessage(readStudioInstalledAssets(workerData as Parameters<typeof readStudioInstalledAssets>[0]))
