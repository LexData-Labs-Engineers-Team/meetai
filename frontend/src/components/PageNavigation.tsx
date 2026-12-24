import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { ArrowLeft, ArrowRight, ChevronRight, Home } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface Crumb {
  label: string;
  to: string;
}

// Kept outside React so it survives page changes (each page mounts its own Layout).
let furthestIndex = 0;

const historyIndex = (): number => {
  const idx = (window.history.state as { idx?: number } | null)?.idx;
  return typeof idx === "number" ? idx : 0;
};

const TOP_PAGES: Record<string, string> = {
  "/userdashboard": "Dashboard",
  "/meetings": "My Meetings",
  "/summarize": "Summarize Meeting",
  "/record": "Screen Record",
  "/admin": "Admin Dashboard",
  "/admin/meetings": "All Meetings",
  "/admin/users": "Users",
  "/admin/analytics": "Analytics",
  "/admin/api-integration": "API Integration",
};

/** The path from the home page to the current page, e.g. My Meetings › Meeting › Video. */
export function breadcrumbsFor(pathname: string): Crumb[] {
  const path = pathname.replace(/\/+$/, "") || "/";
  const isAdmin = path === "/admin" || path.startsWith("/admin/");
  const crumbs: Crumb[] = isAdmin
    ? [{ label: "Admin Dashboard", to: "/admin" }]
    : [{ label: "Dashboard", to: "/userdashboard" }];

  const meetingMatch = path.match(/^(\/admin)?\/meetings\/([^/]+)(\/play)?$/);
  if (meetingMatch) {
    const base = `${meetingMatch[1] ?? ""}/meetings`;
    crumbs.push({ label: isAdmin ? "All Meetings" : "My Meetings", to: base });
    crumbs.push({ label: "Meeting", to: `${base}/${meetingMatch[2]}` });
    if (meetingMatch[3]) crumbs.push({ label: "Video", to: path });
    return crumbs;
  }

  const label = TOP_PAGES[path];
  if (label && path !== crumbs[0].to) crumbs.push({ label, to: path });
  return crumbs;
}

/** Where Back goes when there is no earlier page in this window (e.g. app just opened). */
const parentOf = (pathname: string): string | null => {
  const crumbs = breadcrumbsFor(pathname);
  return crumbs.length > 1 ? crumbs[crumbs.length - 2].to : null;
};

export function PageNavigation() {
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const [index, setIndex] = useState(historyIndex);

  useEffect(() => {
    const idx = historyIndex();
    // A new page opened from here wipes out the old "forward" pages.
    furthestIndex = navigationType === "PUSH" ? idx : Math.max(furthestIndex, idx);
    setIndex(idx);
  }, [location.key, navigationType]);

  const crumbs = breadcrumbsFor(location.pathname);
  const parent = parentOf(location.pathname);
  const canGoBack = index > 0 || parent !== null;
  const canGoForward = index < furthestIndex;
  const homePath = crumbs[0].to;

  const goBack = () => {
    if (index > 0) navigate(-1);
    else if (parent) navigate(parent);
  };

  return (
    <nav aria-label="Page navigation" className="flex min-w-0 items-center gap-1">
      <NavButton label="Back" disabled={!canGoBack} onClick={goBack}>
        <ArrowLeft className="h-4 w-4" />
      </NavButton>
      <NavButton label="Forward" disabled={!canGoForward} onClick={() => navigate(1)}>
        <ArrowRight className="h-4 w-4" />
      </NavButton>
      <NavButton
        label="Dashboard"
        disabled={location.pathname === homePath}
        onClick={() => navigate(homePath)}
      >
        <Home className="h-4 w-4" />
      </NavButton>

      <ol className="ml-3 hidden min-w-0 items-center gap-1 text-sm text-muted-foreground sm:flex">
        {crumbs.map((crumb, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={crumb.to} className="flex min-w-0 items-center gap-1">
              {i > 0 && <ChevronRight className="h-3.5 w-3.5 flex-shrink-0" aria-hidden />}
              {last ? (
                <span className="truncate font-medium text-foreground" aria-current="page">
                  {crumb.label}
                </span>
              ) : (
                <Link to={crumb.to} className="truncate hover:text-foreground hover:underline">
                  {crumb.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function NavButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* The span keeps the tooltip working while the button is disabled. */}
        <span tabIndex={-1}>
          <Button
            variant="outline"
            size="icon"
            className="h-9 w-9"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          >
            {children}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
