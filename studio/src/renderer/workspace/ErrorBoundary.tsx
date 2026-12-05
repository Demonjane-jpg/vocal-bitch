import React from 'react';

interface ErrorBoundaryProps {
  label?: string;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  public state: ErrorBoundaryState = { hasError: false, message: '' };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected rendering error'
    };
  }

  public componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[ErrorBoundary:${this.props.label ?? 'App'}]`, error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  public render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="vb-glass-panel"
          style={{
            padding: 14,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            alignItems: 'flex-start',
            width: '100%',
            height: '100%',
            justifyContent: 'center'
          }}
        >
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--vb-danger)' }}>
            {this.props.label ? `${this.props.label} encountered an error` : 'Something went wrong'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--vb-text-secondary)', wordBreak: 'break-word' }}>
            {this.state.message}
          </div>
          <button className="vb-btn" onClick={this.handleReset}>
            Reload Panel
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
