export type OpenCalls = string[]
export type Runs = string[][]

declare module 'claude-code' {
  interface PluginState {
    'compact-tool-rows': { open: Shaped<OpenCalls>; runs: Shaped<Runs> }
  }
}
