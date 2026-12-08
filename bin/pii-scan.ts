#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { runPiiScan } from '../src/hygiene/scan-cli.ts';

process.exitCode = await runPiiScan(process.argv.slice(2));
