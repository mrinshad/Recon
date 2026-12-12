import { Component, type ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";

export class ResultBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <Alert variant="destructive" className="mt-3"><AlertDescription>Recon could not display this result. Run the check again.</AlertDescription></Alert>
      : this.props.children;
  }
}
