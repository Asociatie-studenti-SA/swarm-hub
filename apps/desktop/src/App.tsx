import { useEffect, useState } from "react";
import { DoctorDrawer } from "./components/DoctorDrawer";
import { controlApi, subscribeControlEvents } from "./lib/api";
import type { ControlSnapshot, DoctorReport, RunnerLogEntry } from "./lib/types";
import { CreateWizard } from "./pages/CreateWizard";
import { HostDashboard } from "./pages/HostDashboard";
import { JoinPage } from "./pages/JoinPage";
import { LandingPage, type RecentSessionItem } from "./pages/LandingPage";
import { WorkerDashboard } from "./pages/WorkerDashboard";

const RECENT_KEY = "swarmhub_recent_sessions_v1";

function loadRecent(): RecentSessionItem[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    return raw ? (JSON.parse(raw) as RecentSessionItem[]) : [];
  } catch {
    return [];
  }
}

export function App() {
  const [route, setRoute] = useState<"landing" | "create" | "join">("landing");
  const [controlState, setControlState] = useState<ControlSnapshot | null>(null);
  const [doctor, setDoctor] = useState<DoctorReport | null>(null);
  const [doctorOpen, setDoctorOpen] = useState(false);
  const [doctorLoading, setDoctorLoading] = useState(false);

  const [hostLogs, setHostLogs] = useState<RunnerLogEntry[]>([]);
  const [orchLogs, setOrchLogs] = useState<RunnerLogEntry[]>([]);
  const [workerLogs, setWorkerLogs] = useState<RunnerLogEntry[]>([]);
  const [recentSessions, setRecentSessions] = useState<RecentSessionItem[]>(() => loadRecent());
  const [prefill, setPrefill] = useState<{ sessionName?: string; repoUrl?: string }>({});
  const [joinInvitePrefill, setJoinInvitePrefill] = useState<string | undefined>(undefined);

  const refreshDoctor = async () => {
    setDoctorLoading(true);
    try {
      const rep = await controlApi.getDoctor();
      setDoctor(rep);
    } catch {
      // Ignore if control server is still booting
    } finally {
      setDoctorLoading(false);
    }
  };

  useEffect(() => {
    void refreshDoctor();
    void controlApi.getState().then(setControlState).catch(() => {});

    let cleanup: (() => void) | undefined;
    void subscribeControlEvents({
      onState: (next) => {
        setControlState(next);
        if (next.mode === "host" && next.host) {
          const item: RecentSessionItem = {
            sessionName: next.host.sessionName,
            repoUrl: next.host.snapshot.pipeline?.repo_url || "",
            connectivityMode: next.host.connectivityMode,
            savedAt: Date.now()
          };
          setRecentSessions((prev) => {
            const filtered = prev.filter((x) => x.sessionName !== item.sessionName);
            const updated = [item, ...filtered].slice(0, 5);
            localStorage.setItem(RECENT_KEY, JSON.stringify(updated));
            return updated;
          });
        }
      },
      onLog: ({ target, entry }) => {
        if (target === "host") setHostLogs((prev) => [...prev.slice(-299), entry]);
        else if (target === "orchestrator") setOrchLogs((prev) => [...prev.slice(-299), entry]);
        else setWorkerLogs((prev) => [...prev.slice(-299), entry]);
      }
    }).then((fn) => {
      cleanup = fn;
    });

    return () => cleanup?.();
  }, []);

  const handleStopHost = () => {
    void controlApi.stopHost().then((res) => {
      setControlState(res.state);
      setHostLogs([]);
      setOrchLogs([]);
      setRoute("landing");
    });
  };

  const handleStopWorker = () => {
    void controlApi.stopWorker().then((res) => {
      setControlState(res.state);
      setWorkerLogs([]);
      setRoute("landing");
    });
  };

  let screen = (
    <LandingPage
      doctor={doctor}
      recentSessions={recentSessions}
      onCreate={() => {
        setPrefill({});
        setRoute("create");
      }}
      onJoin={(inviteCode) => {
        setJoinInvitePrefill(inviteCode);
        setRoute("join");
      }}
      onOpenDoctor={() => setDoctorOpen(true)}
      onSelectRecent={(item) => {
        setPrefill({ sessionName: item.sessionName, repoUrl: item.repoUrl });
        setRoute("create");
      }}
    />
  );

  if (controlState?.mode === "host" && controlState.host) {
    screen = (
      <HostDashboard
        host={controlState.host}
        doctor={doctor}
        liveLogs={hostLogs}
        orchLogs={orchLogs}
        onOpenDoctor={() => setDoctorOpen(true)}
        onStopHost={handleStopHost}
      />
    );
  } else if (controlState?.mode === "worker" && controlState.worker?.pairing.state === "RUNNING") {
    screen = (
      <WorkerDashboard
        worker={controlState.worker}
        doctor={doctor}
        liveLogs={workerLogs}
        onOpenDoctor={() => setDoctorOpen(true)}
        onStopWorker={handleStopWorker}
      />
    );
  } else if (route === "create") {
    screen = (
      <CreateWizard
        doctor={doctor}
        initialSessionName={prefill.sessionName}
        initialRepoUrl={prefill.repoUrl}
        onBack={() => setRoute("landing")}
        onLaunched={() => {
          void controlApi.getState().then(setControlState);
        }}
      />
    );
  } else if (route === "join") {
    screen = (
      <JoinPage
        doctor={doctor}
        controlState={controlState}
        initialInviteCode={joinInvitePrefill}
        onBack={() => setRoute("landing")}
        onCancelWait={handleStopWorker}
      />
    );
  }

  return (
    <>
      {screen}
      <DoctorDrawer
        open={doctorOpen}
        doctor={doctor}
        loading={doctorLoading}
        onRefresh={() => void refreshDoctor()}
        onClose={() => setDoctorOpen(false)}
      />
    </>
  );
}
export default App;
