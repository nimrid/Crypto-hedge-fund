import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  sectionName?: string;
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export default class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error?.message || 'Unexpected rendering error' };
  }

  componentDidCatch(error: Error) {
    console.error(`[ErrorBoundary:${this.props.sectionName ?? 'view'}]`, error);
  }

  handleReset = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="mx-auto my-8 max-w-xl rounded-xl border border-slate-800 bg-[#0F1623] p-6">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div className="min-w-0 flex-1">
              <h3 className="font-display text-sm font-semibold text-slate-100">
                {this.props.sectionName
                  ? `${this.props.sectionName} encountered a display error`
                  : 'View encountered a display error'}
              </h3>
              <p className="mt-1 text-xs text-slate-400 break-words">{this.state.message}</p>
              <button
                type="button"
                onClick={this.handleReset}
                className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-teal-500/50 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reload view
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
