import { Component, type ReactNode } from 'react'

/** A screen that throws shows a message instead of a blank window. */
export class ErrorBoundary extends Component<
  { children: ReactNode; resetKey?: string },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidUpdate(prev: { resetKey?: string }): void {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null })
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div role="alert" className="flex h-full items-center justify-center p-8">
        <div className="max-w-md rounded-lg border border-border bg-card p-5 text-[13px] shadow-card">
          <div className="font-semibold">Something went wrong on this screen</div>
          <p className="mt-1 text-muted-foreground">{this.state.error.message}</p>
          <button
            type="button"
            className="mt-3 text-primary hover:underline"
            onClick={() => this.setState({ error: null })}
          >
            Try again
          </button>
        </div>
      </div>
    )
  }
}
