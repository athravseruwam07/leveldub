import { Compass } from "lucide-react";
import { AppHeader } from "../components/AppHeader";
import { ButtonLink } from "../components/Button";
import { StatusView } from "../components/StatusView";

export function NotFoundPage() {
  return (
    <div className="min-h-dvh">
      <AppHeader />
      <StatusView
        icon={<Compass className="size-5" strokeWidth={1.75} />}
        title="Page not found"
        actions={<ButtonLink to="/">Go home</ButtonLink>}
      >
        There's nothing at this address.
      </StatusView>
    </div>
  );
}
