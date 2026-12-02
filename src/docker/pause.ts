import { checkInterrupted, run, withoutOperationSignal } from '../operations/process.js'

/**
 * Pauses the running containers that mount any of `volumes`, runs `work`, and
 * unpauses them again, also when `work` fails or the operation is
 * interrupted. Containers that do not run, such as ones that are paused
 * already, are left alone.
 */
export async function withPausedContainers<T>(volumes: string[], cwd: string, work: () => Promise<T>): Promise<T> {
  // Without a volume filter, docker ps would list every running container.
  if (volumes.length === 0)
    return work()
  // Docker ORs the volume filters and ANDs them with the status filter.
  const running = await run('docker', [
    'ps',
    '--quiet',
    '--no-trunc',
    '--filter',
    'status=running',
    ...volumes.flatMap(volume => ['--filter', `volume=${volume}`]),
  ], cwd)
  const paused: string[] = []
  try {
    for (const container of running.split('\n').filter(Boolean)) {
      checkInterrupted()
      // An interrupt lets the pause finish, so the container is unpaused exactly when it was paused.
      await withoutOperationSignal(async () => run('docker', ['pause', container], cwd))
      paused.push(container)
    }
    return await work()
  }
  finally {
    // run() refuses to start a command once the operation is interrupted.
    if (paused.length > 0)
      await withoutOperationSignal(async () => run('docker', ['unpause', ...paused], cwd))
  }
}
