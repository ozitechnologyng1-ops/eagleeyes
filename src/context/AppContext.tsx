import React, { createContext, useContext, useState, useEffect, ReactNode } from "react";
import { supabase } from "../lib/supabase";
import toast from "react-hot-toast";
import { getVoterScope } from "../lib/voterScope";
import { queryVoterRegister, type VoterFilters, type VoterPage } from "../lib/voterRegister";
import {
  deleteAgentApi,
  loginAgent,
  logoutAgent,
  restoreAgent,
  writeAgent,
} from "../lib/agentAuth";
import { sendRegistrationSms } from "../lib/smsService";
import { readAgentSession, SESSION_CHANGED_EVENT, SESSION_KEY } from "../lib/agentSession";
import type { FormReviewFinding } from "../../supabase/functions/analyze-result/form-identity";
import {
  parseResultVenueStatus,
  type ResultVenueReading,
  type ResultVenueStatus,
} from "../lib/resultVenue";

type ResultAnalysis = { results: any; ai_used?: string; form_review?: FormReviewFinding[] };

export type Role = "national_admin" | "state_admin" | "lga_admin" | "ward_admin" | "pu_agent";

export const roleHierarchy: Record<Role, number> = {
  national_admin: 4,
  state_admin: 3,
  lga_admin: 2,
  ward_admin: 1,
  pu_agent: 0,
};
export type LocationType = "national" | "state" | "lga" | "ward" | "pu";
export type ElectionGroup = "national" | "state";

export interface Location {
  id: string;
  type: LocationType;
  name: string;
  parentId: string | null;
  code?: string;
  address?: string;
}

export interface User {
  id: string;
  name: string;
  firstName?: string;
  lastName?: string;
  role: Role;
  phone: string;
  locationId: string;
  locationName?: string;
  // Jurisdiction IDs for scoped hierarchy views
  stateId?: number | null;
  lgaId?: number | null;
  wardId?: number | null;
  puId?: number | null;
  lagosPollingUnitId?: number | null;
  puid?: string | null;
  puCode?: string | null;
  picture?: string;
  bankName?: string;
  accountName?: string;
  accountNumber?: string;
  paymentStatus?: string;
  approvalCode?: string | null;
}

export interface Agent {
  id: string;
  name: string;
  firstName?: string;
  lastName?: string;
  role: Role;
  status: "active" | "suspended" | "revoked";
  locationId: string;
  phone: string;
  bankName?: string;
  accountName?: string;
  accountNumber?: string;
  picture?: string;
  stateId?: number | null;
  lgaId?: number | null;
  wardId?: number | null;
  puId?: number | null;
  lagosPollingUnitId?: number | null;
  password?: string;
  approved?: boolean;
  registrationCompleted?: boolean;
}

export interface CoverageStat {
  covered: number;
  total: number;
}

export interface DeploymentStats {
  state?: CoverageStat;
  lga?: CoverageStat;
  ward?: CoverageStat;
  pu?: CoverageStat;
}

export interface VoterNote {
  text: string;
  agentId: string;
  agentName: string;
  createdAt: string;
}

export interface Voter {
  id: string;
  name: string;
  vin?: string;
  puId?: string;
  phone?: string;
  dob?: string;
  image?: string;
  status: "ADC Supporter" | "Undecided" | "Opposition" | "Unreachable";
  locationId: string; // PU id
  stateId?: number | null;
  lgaId?: number | null;
  wardId?: number | null;
  puNumberId?: number | null;
  notes?: VoterNote[];
  contact_logs?: {
    type: "whatsapp" | "sms" | "call";
    agentId: string;
    agentName: string;
    timestamp: string;
  }[];
}

interface AppState {
  user: User | null;
  locations: Location[];
  agents: Agent[];
  voters: Voter[];
  stats: {
    canvassing: {
      canvassed: number;
      target: number;
      stances: { name: string; count: number }[];
    };
    agents: {
      total: number;
      active: number;
      byRole: Record<string, number>;
    };
    elections: Record<
      string,
      {
        registeredVoters: number;
        accreditedVoters: number;
        validVotes: number;
        voidVotes: number;
        totalVotes: number;
        partyResults: { name: string; votes: number }[];
      }
    >;
    uploadProgress: number;
    deployment?: DeploymentStats;
  };
  isMockMode: boolean;
  activeElectionGroup: ElectionGroup;
  toggleMockMode: () => void;
  endAllMockElections: () => void;
  setActiveElectionGroup: (group: ElectionGroup) => void;
  totalVotersCount: number;
  voterTotalCount: number | null;
  isLoadingVoterCount: boolean;
  voterCountError: boolean;
  voterHasNextPage: boolean;
  voterLoadedCount: number;
  voterSearchLatencyMs: number | null;
  voterLoadError: { message: string; page: number } | null;
  electionResults: any[];
  login: (phone: string, password: string) => Promise<void>;
  logout: () => void;
  updateUser: (updates: Partial<User>) => Promise<void>;
  updateVoterStatus: (id: string, status: Voter["status"]) => void;
  updateVoterDetails: (id: string, updates: Partial<Voter>) => Promise<void>;
  logVoterContact: (id: string, type: "whatsapp" | "sms" | "call") => Promise<void>;
  addVoterNote: (id: string, text: string) => Promise<void>;
  submitResult: (
    puId: string,
    electionId: string,
    data: any,
    imageFile: File | null,
    venueReading?: ResultVenueReading,
    pollingUnitReview?: string,
  ) => Promise<ResultVenueStatus | undefined>;
  deleteResult: (id: string) => Promise<void>;
  clearElectionResults: (electionType: string) => Promise<void>;
  refreshElectionStats: () => Promise<void>;
  addAgent: (agent: Omit<Agent, "id">) => Promise<void>;
  updateAgent: (id: string, updates: Partial<Agent>) => Promise<void>;
  updateAgentStatus: (id: string, status: Agent["status"]) => Promise<void>;
  deleteAgent: (id: string) => Promise<void>;
  addLocation: (location: Omit<Location, "id">) => void;
  updateLocation: (id: string, updates: Partial<Location>) => void;
  getDescendantLocations: (locationId: string) => Location[];
  analyzeResultImage: (file: File, electionType: string) => Promise<ResultAnalysis>;
  votersPage: number;
  isLoadingVoters: boolean;
  fetchVotersPage: (
    page: number,
    filters?: {
      stateId?: number | null;
      lgaId?: number | null;
      wardId?: number | null;
      puId?: number | null;
      puid?: string | null;
      searchTerm?: string | null;
      status?: string | null;
      party?: string | null;
      lastId?: number;
      signal?: AbortSignal;
    },
  ) => Promise<
    | {
        total_count: number | null;
        loaded_count: number;
        voters: Voter[];
        durationMs: number;
      }
    | undefined
  >;
  voterStateFilter: number | null;
  setVoterStateFilter: (stateId: number | null) => void;
  voterLgaFilter: number | null;
  setVoterLgaFilter: (lgaId: number | null) => void;
  voterWardFilter: number | null;
  setVoterWardFilter: (wardId: number | null) => void;
  voterPuFilter: number | null;
  setVoterPuFilter: (puId: number | null) => void;
  refreshDeploymentStats?: () => Promise<void>;
}

const AppContext = createContext<AppState | undefined>(undefined);

export function AppProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isRestoringSession, setIsRestoringSession] = useState(true);
  const [sessionRestoreFailed, setSessionRestoreFailed] = useState(false);

  const [totalVotersCount, setTotalVotersCount] = useState<number>(0);
  const [voterTotalCount, setVoterTotalCount] = useState<number | null>(null);
  const [isLoadingVoterCount, setIsLoadingVoterCount] = useState(false);
  const [voterCountError, setVoterCountError] = useState(false);
  const [voterHasNextPage, setVoterHasNextPage] = useState(false);
  const [voterLoadedCount, setVoterLoadedCount] = useState<number>(0);
  const [voterSearchLatencyMs, setVoterSearchLatencyMs] = useState<number | null>(null);
  const [voterLoadError, setVoterLoadError] = useState<{ message: string; page: number } | null>(
    null,
  );
  const [votersPage, setVotersPage] = useState<number>(1);
  const [isLoadingVoters, setIsLoadingVoters] = useState<boolean>(false);
  const [voterStateFilter, setVoterStateFilter] = useState<number | null>(null);
  const [voterLgaFilter, setVoterLgaFilter] = useState<number | null>(null);
  const [voterWardFilter, setVoterWardFilter] = useState<number | null>(null);
  const [voterPuFilter, setVoterPuFilter] = useState<number | null>(null);
  const voterRequestRef = React.useRef(0);
  const voterControllerRef = React.useRef<AbortController | null>(null);
  const voterQueryStateRef = React.useRef<{
    key: string;
    total: number | null;
    countedAt: number;
    cursors: Record<number, number>;
  }>({ key: "", total: null, countedAt: 0, cursors: { 1: 0 } });
  const [locations, setLocations] = useState<Location[]>([
    { id: "nat1", type: "national", name: "Nigeria", parentId: null },
  ]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [voters, setVoters] = useState<Voter[]>([]);
  const [isMockMode, setIsMockMode] = useState(false);
  const [activeElectionGroup, setActiveElectionGroup] = useState<ElectionGroup>("national");
  const [electionResults, setElectionResults] = useState<any[]>([]);
  const [stats, setStats] = useState<AppState["stats"]>({
    canvassing: {
      canvassed: 0,
      target: 0,
      stances: [
        { name: "ADC Supporter", count: 0 },
        { name: "Undecided", count: 0 },
        { name: "Opposition", count: 0 },
        { name: "Unreachable", count: 0 },
      ],
    },
    agents: {
      total: 0,
      active: 0,
      byRole: {},
    },
    deployment: {
      lga: { covered: 0, total: 0 },
      ward: { covered: 0, total: 0 },
      pu: { covered: 0, total: 0 },
    },
    elections: {
      presidential: {
        registeredVoters: 0,
        accreditedVoters: 6543210,
        validVotes: 420000,
        voidVotes: 15000,
        totalVotes: 435000,
        partyResults: [
          { name: "ADC", votes: 150000 },
          { name: "APC", votes: 120000 },
          { name: "PDP", votes: 90000 },
          { name: "LP", votes: 40000 },
          { name: "NNPP", votes: 10000 },
          { name: "SDP", votes: 5000 },
          { name: "APGA", votes: 2000 },
          { name: "ZLP", votes: 1500 },
          { name: "YPP", votes: 1000 },
          { name: "PRP", votes: 500 },
        ],
      },
      senate: {
        registeredVoters: 0,
        accreditedVoters: 6543210,
        validVotes: 410000,
        voidVotes: 18000,
        totalVotes: 428000,
        partyResults: [
          { name: "ADC", votes: 160000 },
          { name: "APC", votes: 110000 },
          { name: "PDP", votes: 85000 },
          { name: "LP", votes: 35000 },
          { name: "NNPP", votes: 12000 },
          { name: "SDP", votes: 4000 },
          { name: "APGA", votes: 2000 },
          { name: "ZLP", votes: 1000 },
          { name: "YPP", votes: 500 },
          { name: "PRP", votes: 500 },
        ],
      },
      house: {
        registeredVoters: 0,
        accreditedVoters: 6543210,
        validVotes: 405000,
        voidVotes: 12000,
        totalVotes: 417000,
        partyResults: [
          { name: "ADC", votes: 155000 },
          { name: "APC", votes: 115000 },
          { name: "PDP", votes: 80000 },
          { name: "LP", votes: 38000 },
          { name: "NNPP", votes: 11000 },
          { name: "SDP", votes: 3000 },
          { name: "APGA", votes: 2000 },
          { name: "ZLP", votes: 1000 },
          { name: "YPP", votes: 500 },
          { name: "PRP", votes: 500 },
        ],
      },
      governorship: {
        registeredVoters: 0,
        accreditedVoters: 6543210,
        validVotes: 0,
        voidVotes: 0,
        totalVotes: 0,
        partyResults: [],
      },
      state_house: {
        registeredVoters: 0,
        accreditedVoters: 6543210,
        validVotes: 0,
        voidVotes: 0,
        totalVotes: 0,
        partyResults: [],
      },
    },
    uploadProgress: 45,
  });

  const refreshElectionStats = React.useCallback(async () => {
    try {
      // Revert to simple select because DB schema lacks foreign keys for joined lookup
      const { data: resultsData, error } = await supabase.from("election_results").select("*");

      if (error) throw error;

      const results = resultsData || [];

      // Secondary lookup for names to handle large dataset/no FK limitations
      const lgaIds = Array.from(
        new Set(results.map((r) => r.local_governments_id).filter(Boolean)),
      );
      const wardIds = Array.from(new Set(results.map((r) => r.wards_id).filter(Boolean)));
      const puIds = Array.from(new Set(results.map((r) => r.polling_units_id).filter(Boolean)));

      const [{ data: lgaNames }, { data: wardNames }, { data: puNames }] = await Promise.all([
        lgaIds.length
          ? supabase.from("local_governments").select("id, name").in("id", lgaIds)
          : Promise.resolve({ data: [] }),
        wardIds.length
          ? supabase.from("wards").select("id, name").in("id", wardIds)
          : Promise.resolve({ data: [] }),
        puIds.length
          ? supabase.from("polling_units").select("id, name").in("id", puIds)
          : Promise.resolve({ data: [] }),
      ]);

      // Flatten the data with names
      const flattenedResults = results.map((r) => ({
        ...r,
        lga_name: lgaNames?.find((l) => String(l.id) === String(r.local_governments_id))?.name,
        ward_name: wardNames?.find((w) => String(w.id) === String(r.wards_id))?.name,
        pu_name: puNames?.find((p) => String(p.id) === String(r.polling_units_id))?.name,
      }));

      setElectionResults(flattenedResults);

      const aggregated: AppState["stats"]["elections"] = {
        presidential: {
          registeredVoters: 0,
          accreditedVoters: 0,
          validVotes: 0,
          voidVotes: 0,
          totalVotes: 0,
          partyResults: [],
        },
        senate: {
          registeredVoters: 0,
          accreditedVoters: 0,
          validVotes: 0,
          voidVotes: 0,
          totalVotes: 0,
          partyResults: [],
        },
        house: {
          registeredVoters: 0,
          accreditedVoters: 0,
          validVotes: 0,
          voidVotes: 0,
          totalVotes: 0,
          partyResults: [],
        },
        governorship: {
          registeredVoters: 0,
          accreditedVoters: 0,
          validVotes: 0,
          voidVotes: 0,
          totalVotes: 0,
          partyResults: [],
        },
        state_house: {
          registeredVoters: 0,
          accreditedVoters: 0,
          validVotes: 0,
          voidVotes: 0,
          totalVotes: 0,
          partyResults: [],
        },
      };

      resultsData?.forEach((row: any) => {
        const type = row.election_type as keyof typeof aggregated;
        if (!aggregated[type]) return;

        const resJson = row.results_json || {};
        aggregated[type].registeredVoters += resJson.number_of_voters_on_register || 0;
        aggregated[type].accreditedVoters += resJson.number_of_accredited_voters || 0;
        aggregated[type].validVotes += row.total_valid || 0;
        aggregated[type].voidVotes += row.total_rejected || 0;
        aggregated[type].totalVotes += row.total_cast || 0;

        // Aggregate party results
        const parties = resJson.political_party_results || [];
        parties.forEach((p: any) => {
          const partyName = (p.party || "").toUpperCase();
          if (!partyName) return;

          let partyEntry = aggregated[type].partyResults.find((pr) => pr.name === partyName);
          if (partyEntry) {
            partyEntry.votes += p.votes_in_figures || 0;
          } else {
            aggregated[type].partyResults.push({ name: partyName, votes: p.votes_in_figures || 0 });
          }
        });
      });

      // Sort party results by votes descending
      Object.keys(aggregated).forEach((key) => {
        aggregated[key as keyof typeof aggregated].partyResults.sort((a, b) => b.votes - a.votes);
      });

      setStats((prev) => ({ ...prev, elections: aggregated }));
    } catch (err) {
      console.error("❌ Failed to refresh election stats", err);
    }
  }, [user]);

  const refreshAgentStats = React.useCallback(async () => {
    try {
      const roles: Role[] = [
        "national_admin",
        "state_admin",
        "lga_admin",
        "ward_admin",
        "pu_agent",
      ];
      const byRole: Record<string, number> = {};
      let total = 0;
      let active = 0;

      // We run parallel count queries to get accurate totals per role within jurisdiction
      const countPromises = roles.map(async (role) => {
        let query = supabase
          .from("agents")
          .select("id", { count: "exact", head: true })
          .eq("role", role);

        if (user) {
          // Hierarchy check: national and state admins see their own cadre and subordinate roles
          const isRoleVisible =
            user.role === "national_admin" || user.role === "state_admin"
              ? roleHierarchy[role] <= roleHierarchy[user.role]
              : roleHierarchy[role] < roleHierarchy[user.role];

          if (!isRoleVisible) {
            return { role, count: 0, activeCount: 0 };
          }

          if (user.role === "state_admin" && user.stateId) {
            query = query.eq("state_id", user.stateId);
          } else if (user.role === "lga_admin" && user.lgaId) {
            query = query.eq("local_governments_id", user.lgaId);
          } else if (user.role === "ward_admin" && user.wardId) {
            query = query.eq("wards_id", user.wardId);
          } else if (user.role === "pu_agent" && user.puId) {
            query = query.eq("polling_units_id", user.puId);
          }
        }

        const { count } = await query;
        const { count: actCount } = await query.eq("status", "Active");

        return { role, count: count || 0, activeCount: actCount || 0 };
      });

      const results = await Promise.all(countPromises);

      results.forEach((r) => {
        byRole[r.role] = r.count;
        total += r.count;
        active += r.activeCount;
      });

      setStats((prev) => ({
        ...prev,
        agents: { total, active, byRole },
      }));
    } catch (err) {
      console.error("❌ Failed to refresh agent stats", err);
    }
  }, [user]);

  const refreshDeploymentStats = React.useCallback(async () => {
    if (!user) return;
    try {
      const depStats: DeploymentStats = {};

      // ─── Query Helpers ──────────────────────────────────────────────
      const getCoverage = async (
        sourceTable: string,
        agentRole: Role,
        filterKey: string | null,
        filterVal: any,
        distinctCol: string,
        agentFilterKeyOverride?: string | null,
      ) => {
        let tableQuery = supabase.from(sourceTable).select("*", { count: "exact", head: true });
        if (filterKey && filterVal !== undefined && filterVal !== null) {
          tableQuery = tableQuery.eq(filterKey, filterVal);
        }
        const { count: total } = await tableQuery;

        const agentKey = agentFilterKeyOverride !== undefined ? agentFilterKeyOverride : filterKey;
        let agentQuery = supabase
          .from("agents")
          .select(`${distinctCol}, status`)
          .eq("role", agentRole)
          .not(distinctCol, "is", null);

        if (agentKey && filterVal !== undefined && filterVal !== null) {
          agentQuery = agentQuery.eq(agentKey, filterVal);
        }

        const { data: cov } = await agentQuery;
        const validAgents = (cov || []).filter((a: any) => {
          const s = (a.status || "active").toLowerCase();
          return s !== "revoked";
        });
        const unique = new Set(validAgents.map((d: any) => d[distinctCol]));

        return { covered: unique.size, total: total || 0 };
      };

      const wardId =
        user.wardId ||
        (user.locationId?.startsWith("ward_")
          ? parseInt(user.locationId.replace("ward_", ""))
          : null);
      const lgaId =
        user.lgaId ||
        (user.locationId?.startsWith("lga_")
          ? parseInt(user.locationId.replace("lga_", ""))
          : null);
      const stateId =
        user.stateId ||
        (user.locationId?.startsWith("state_")
          ? parseInt(user.locationId.replace("state_", ""))
          : null);

      // ─── Scoped Logic ──────────────────────────────────────────────
      if (user.role === "ward_admin") {
        // For ward admin, only coverage for PU will be shown
        if (wardId) {
          depStats.pu = await getCoverage(
            "polling_units",
            "pu_agent",
            "ward_id",
            wardId,
            "polling_units_id",
            "wards_id",
          );
        }
      } else if (user.role === "lga_admin") {
        if (lgaId) {
          depStats.ward = await getCoverage(
            "wards",
            "ward_admin",
            "localgovernment_id",
            lgaId,
            "wards_id",
            "local_governments_id",
          );
          depStats.pu = await getCoverage(
            "polling_units",
            "pu_agent",
            "localgovernment_id",
            lgaId,
            "polling_units_id",
            "local_governments_id",
          );
        }
      } else if (user.role === "state_admin") {
        if (stateId) {
          depStats.state = await getCoverage(
            "states",
            "state_admin",
            "id",
            stateId,
            "state_id",
            "state_id",
          );
          depStats.lga = await getCoverage(
            "local_governments",
            "lga_admin",
            "state_id",
            stateId,
            "local_governments_id",
            "state_id",
          );
          depStats.ward = await getCoverage(
            "wards",
            "ward_admin",
            "state_id",
            stateId,
            "wards_id",
            "state_id",
          );
          depStats.pu = await getCoverage(
            "polling_units",
            "pu_agent",
            "state_id",
            stateId,
            "polling_units_id",
            "state_id",
          );
        }
      } else if (user.role === "national_admin") {
        depStats.state = await getCoverage("states", "state_admin", null, null, "state_id", null);
        depStats.lga = await getCoverage(
          "local_governments",
          "lga_admin",
          null,
          null,
          "local_governments_id",
          null,
        );
        depStats.ward = await getCoverage("wards", "ward_admin", null, null, "wards_id", null);
        depStats.pu = await getCoverage(
          "polling_units",
          "pu_agent",
          null,
          null,
          "polling_units_id",
          null,
        );
      }

      setStats((prev) => ({ ...prev, deployment: depStats }));
    } catch (err) {
      console.error("❌ Failed to calculate deployment stats", err);
    }
  }, [user]);

  // Requests carry the server-issued agent session through the Supabase client.

  useEffect(() => {
    Promise.resolve(refreshElectionStats()).catch((error: unknown) =>
      console.error("Async operation failed in AppContext", error),
    );
    Promise.resolve(refreshAgentStats()).catch((error: unknown) =>
      console.error("Async operation failed in AppContext", error),
    );
    Promise.resolve(refreshDeploymentStats()).catch((error: unknown) =>
      console.error("Async operation failed in AppContext", error),
    );
  }, [refreshElectionStats, refreshAgentStats, refreshDeploymentStats]);

  // Auto-resolve puid and puCode for logged-in PU agents if missing from stored session
  useEffect(() => {
    if (user && user.role === "pu_agent" && (user.puId || user.lagosPollingUnitId) && !user.puid) {
      const pid = user.puId || user.lagosPollingUnitId;
      supabase
        .from("polling_units")
        .select('"puId", pu_code, no')
        .eq("id", pid)
        .single()
        .then(({ data }) => {
          if (data && (data.puId || data.pu_code)) {
            const resolvedPuid = data.puId || data.pu_code;
            const updatedUser = { ...user, puid: resolvedPuid, puCode: data.no || user.puCode };
            setUser(updatedUser);
            localStorage.setItem("eagleeye_user", JSON.stringify(updatedUser));
          }
        });
    }
  }, [user]);

  // Automatic logout disabled per user request
  // useEffect(() => {
  //   let interval: any;
  //   if (user) {
  //     interval = setInterval(() => {
  //       const timestamp = localStorage.getItem('eagleeye_login_time');
  //       if (timestamp && Date.now() - parseInt(timestamp) >= SESSION_DURATION_MS) {
  //         setUser(null);
  //         localStorage.removeItem('eagleeye_user');
  //         localStorage.removeItem('eagleeye_login_time');
  //         window.location.href = '/login';
  //       }
  //     }, 30000);
  //   }
  //   return () => clearInterval(interval);
  // }, [user]);

  const fetchVotersPage = React.useCallback(
    async (
      page: number,
      customFilters?: VoterFilters & { lastId?: number; signal?: AbortSignal },
    ) => {
      const requestId = ++voterRequestRef.current;
      voterControllerRef.current?.abort();
      const controller = new AbortController();
      voterControllerRef.current = controller;
      const callerSignal = customFilters?.signal;
      const abort = () => controller.abort();
      callerSignal?.addEventListener("abort", abort, { once: true });
      if (callerSignal?.aborted) controller.abort();
      const sessionToken = readAgentSession()?.token;
      const isCurrent = () =>
        requestId === voterRequestRef.current &&
        !controller.signal.aborted &&
        readAgentSession()?.token === sessionToken;
      const scope = getVoterScope(user);
      setVoterLoadError(null);
      setVoterCountError(false);
      if (!scope) {
        setVoters([]);
        setTotalVotersCount(0);
        setVoterTotalCount(null);
        setVoterLoadedCount(0);
        setVoterSearchLatencyMs(null);
        setVoterHasNextPage(false);
        setIsLoadingVoters(false);
        setIsLoadingVoterCount(false);
        voterQueryStateRef.current = { key: "", total: null, countedAt: 0, cursors: { 1: 0 } };
        callerSignal?.removeEventListener("abort", abort);
        return;
      }
      const filters: VoterFilters = {
        stateId: customFilters?.stateId !== undefined ? customFilters.stateId : voterStateFilter,
        lgaId: customFilters?.lgaId !== undefined ? customFilters.lgaId : voterLgaFilter,
        wardId: customFilters?.wardId !== undefined ? customFilters.wardId : voterWardFilter,
        puId: customFilters?.puId !== undefined ? customFilters.puId : voterPuFilter,
        puid: customFilters?.puid || null,
        searchTerm: customFilters?.searchTerm?.trim() || null,
        status: customFilters?.status || null,
        party: customFilters?.party || null,
      };
      const key = JSON.stringify([user?.id, user?.role, sessionToken, scope, filters]);
      if (voterQueryStateRef.current.key !== key) {
        voterQueryStateRef.current = { key, total: null, countedAt: 0, cursors: { 1: 0 } };
      }
      const queryState = voterQueryStateRef.current;
      if (page === 1) queryState.cursors = { 1: 0 };
      const knownTotal =
        page > 1 && queryState.total !== null && Date.now() - queryState.countedAt < 30000
          ? queryState.total
          : undefined;
      setVoterTotalCount(knownTotal ?? null);
      setVoterHasNextPage(false);
      setIsLoadingVoters(true);
      setIsLoadingVoterCount(knownTotal === undefined);
      const startTime = performance.now();
      let mapped: Voter[] = [];
      let durationMs = 0;
      const onPage = (result: VoterPage) => {
        if (!isCurrent()) {
          controller.abort();
          return;
        }
        durationMs = Math.max(1, Math.round(performance.now() - startTime));
        mapped = result.voters.map((v) => ({
          id: String(v.id),
          name: `${v.first_name || ""} ${v.last_name || ""}`.trim() || "Unknown",
          vin: v.puid || "",
          puId: v.puid || "",
          phone: v.phone_number,
          dob: v.dob,
          image: v.image || "",
          status: (v.status || "Undecided") as Voter["status"],
          locationId: v.polling_unit_id ? `pu_${v.polling_unit_id}` : "nat1",
          stateId: v.state_id,
          lgaId: v.localgovernment_id || null,
          wardId: v.ward_id || null,
          puNumberId: v.polling_unit_id || null,
          notes: v.notes || [],
          contact_logs: v.contact_logs || [],
        }));
        if (result.voters.length)
          queryState.cursors[page + 1] = Number(result.voters[result.voters.length - 1].id);
        setVoters(mapped);
        setVotersPage(page);
        setVoterLoadedCount(mapped.length);
        setVoterHasNextPage(result.hasNextPage);
        setVoterSearchLatencyMs(durationMs);
        setIsLoadingVoters(false);
      };
      try {
        const result = await queryVoterRegister(supabase, scope, filters, page, controller.signal, {
          afterId: queryState.cursors[page],
          knownTotal,
          onPage,
        });
        if (!isCurrent()) return;
        setVoterTotalCount(result.total);
        setVoterCountError(result.countError !== null);
        queryState.total = result.total;
        if (result.total !== null && knownTotal === undefined) queryState.countedAt = Date.now();
        if (result.countError) console.warn("Voter count unavailable", result.countError);
        return {
          total_count: result.total,
          loaded_count: mapped.length,
          voters: mapped,
          durationMs,
        };
      } catch (err) {
        if (!isCurrent()) return;
        setVoterLoadError({ message: "Something went wrong. Please try again in a moment.", page });
        setVoterTotalCount(null);
        console.error("Failed to fetch voters", err);
        toast.error("Something went wrong. Please try again.");
      } finally {
        callerSignal?.removeEventListener("abort", abort);
        if (requestId === voterRequestRef.current) {
          setIsLoadingVoters(false);
          setIsLoadingVoterCount(false);
        }
      }
    },
    [
      user?.id,
      user?.stateId,
      user?.role,
      user?.lagosPollingUnitId,
      user?.puId,
      user?.puid,
      user?.lgaId,
      user?.wardId,
      voterStateFilter,
      voterPuFilter,
      voterWardFilter,
      voterLgaFilter,
    ],
  );
  useEffect(() => {
    if (!getVoterScope(user)) return;
    const controller = new AbortController();
    const initialVoterRequest = voterRequestRef.current;
    const fetchSupabaseData = async () => {
      try {
        /* 
         Note: We no longer fetch all agents on boot to prevent performance issues with large datasets.
         Counts are now handled by refreshAgentStats(), and lists are fetched on-demand in the UI components.
        */

        // ── Geographic hierarchy ──────────────────────────────────────
        const nationalNode: Location = {
          id: "nat1",
          type: "national",
          name: "Nigeria",
          parentId: null,
        };
        const geoLocations: Location[] = [nationalNode];

        // 1. Try dedicated geographic tables first
        const { data: statesData } = await supabase
          .from("states")
          .select("*")
          .abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        if (statesData && statesData.length > 0) {
          statesData.forEach((s: any) => {
            geoLocations.push({
              id: `state_${s.id}`,
              type: "state",
              name: s.name,
              parentId: "nat1",
            });
          });
        }

        const { data: lgData } = await supabase
          .from("local_governments")
          .select("id,name,state_id")
          .abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        if (lgData && lgData.length > 0) {
          lgData.forEach((l: any) => {
            geoLocations.push({
              id: `lga_${l.id}`,
              type: "lga",
              name: l.name,
              parentId: `state_${l.state_id}`,
            });
          });
        }

        // Wards and polling_units are loaded lazily per node click in Jurisdictions.tsx
        // to avoid loading 127k+ records into browser memory on boot

        setLocations(geoLocations);

        // ── Voters (lightweight: skip full load for performance, count via RPC) ──
        if (initialVoterRequest === voterRequestRef.current)
          await fetchVotersPage(1, {
            stateId: voterStateFilter,
            lgaId: voterLgaFilter,
            wardId: voterWardFilter,
            puId: voterPuFilter,
            signal: controller.signal,
          });

        if (controller.signal.aborted) return;

        // ── Exact voter count via Postgres RPC ──────────────────────────
        // Build scoped RPC params based on role hierarchy
        const rpcParams: Record<string, any> = {
          p_puid: null,
        };
        const effectiveStateId =
          user?.role === "national_admin" ? voterStateFilter : user?.stateId || voterStateFilter;
        if (effectiveStateId) {
          rpcParams.p_state_id = effectiveStateId;
        }

        if (user?.role === "pu_agent") {
          if (user?.puid) {
            rpcParams.p_puid = user.puid;
          } else if (user?.puId || user?.lagosPollingUnitId) {
            rpcParams.p_polling_unit_id = user.puId || user.lagosPollingUnitId;
          }
        } else if (voterPuFilter) {
          rpcParams.p_polling_unit_id = voterPuFilter;
        } else if (voterWardFilter || (user?.role === "ward_admin" && user?.wardId)) {
          rpcParams.p_ward_id = voterWardFilter || user?.wardId;
        } else if (voterLgaFilter || (user?.role === "lga_admin" && user?.lgaId)) {
          rpcParams.p_lga_id = voterLgaFilter || user?.lgaId;
        }

        const { data: countData, error: countErr } = await supabase
          .rpc("get_voters_count", rpcParams)
          .abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        let currentTarget = 0;
        if (!countErr && countData !== null) {
          currentTarget = countData as number;
          setTotalVotersCount(currentTarget);
        }

        const { data: stanceData, error: stanceErr } = await supabase
          .rpc("get_voter_status_counts", rpcParams)
          .abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        if (!stanceErr && stanceData) {
          const stances = [
            { name: "ADC Supporter", count: 0 },
            { name: "Undecided", count: 0 },
            { name: "Opposition", count: 0 },
            { name: "Unreachable", count: 0 },
          ];
          stanceData.forEach((row: any) => {
            const index = stances.findIndex((s) => s.name === row.status);
            if (index !== -1) stances[index].count = Number(row.count);
          });

          const { data: canvassedCountData } = await supabase
            .rpc("get_canvassed_voters_count", rpcParams)
            .abortSignal(controller.signal);
          if (controller.signal.aborted) return;
          const canvassed = canvassedCountData !== null ? Number(canvassedCountData) : 0;

          setStats((prev) => ({
            ...prev,
            canvassing: {
              canvassed,
              target: currentTarget || prev.canvassing.target,
              stances,
            },
          }));
        }
      } catch (err) {
        if (!controller.signal.aborted) console.error("Failed to load Supabase data", err);
      }
    };
    Promise.resolve(fetchSupabaseData()).catch((error: unknown) =>
      console.error("Async operation failed in AppContext", error),
    );
    return () => controller.abort();
  }, [
    user?.id,
    user?.role,
    user?.stateId,
    user?.lgaId,
    user?.wardId,
    user?.lagosPollingUnitId,
    user?.puId,
    user?.puid,
    voterStateFilter,
    voterLgaFilter,
    voterWardFilter,
    voterPuFilter,
  ]);

  const toggleMockMode = () => setIsMockMode(!isMockMode);
  const endAllMockElections = () => setIsMockMode(false);

  /** SHA-256 hex of a string using the Web Crypto API */
  const applyAgentProfile = async (agentData: any, expectedToken: string) => {
    // Build locationId from the most specific jurisdiction available
    let locationId = "nat1";
    let locationName = "Nigeria";
    let puid: string | null = null;
    let puCode: string | null = null;

    if (agentData.polling_units_id) {
      locationId = `pu_${agentData.polling_units_id}`;
      const { data } = await supabase
        .from("polling_units")
        .select('name, "puId", pu_code, no')
        .eq("id", agentData.polling_units_id)
        .single();
      if (data) {
        locationName = data.name;
        puid = data.puId || data.pu_code || null;
        puCode = data.no || null;
      }
    } else if (agentData.wards_id) {
      locationId = `ward_${agentData.wards_id}`;
      const { data } = await supabase
        .from("wards")
        .select("name")
        .eq("id", agentData.wards_id)
        .single();
      if (data) locationName = data.name;
    } else if (agentData.local_governments_id) {
      locationId = `lga_${agentData.local_governments_id}`;
      const { data } = await supabase
        .from("local_governments")
        .select("name")
        .eq("id", agentData.local_governments_id)
        .single();
      if (data) locationName = data.name;
    } else if (agentData.state_id) {
      locationId = `state_${agentData.state_id}`;
      const { data } = await supabase
        .from("states")
        .select("name")
        .eq("id", agentData.state_id)
        .single();
      if (data) locationName = data.name;
    } else if (agentData.jurisdiction_id) {
      locationId = agentData.jurisdiction_id;
    }

    const loggedInUser = {
      id: agentData.id,
      name: agentData.name,
      firstName: agentData.first_name || agentData.name.split(" ")[0],
      lastName: agentData.last_name || agentData.name.split(" ").slice(1).join(" ") || "",
      role: agentData.role as Role,
      phone: agentData.phone,
      locationId,
      locationName,
      // Store raw IDs for jurisdiction scoping
      stateId: agentData.state_id ?? null,
      lgaId: agentData.local_governments_id ?? null,
      wardId: agentData.wards_id ?? null,
      puId: agentData.polling_units_id ?? agentData.pollingunit_lagos_id ?? null,
      lagosPollingUnitId: agentData.polling_units_id ?? agentData.pollingunit_lagos_id ?? null,
      puid,
      puCode,
      picture: agentData.profile_picture_url || undefined,
      bankName: agentData.bank_name || undefined,
      accountName: agentData.account_name || undefined,
      accountNumber: agentData.account_number || undefined,
      paymentStatus: agentData.payment_status || undefined,
      approvalCode: agentData.approval_code || null,
    };

    if (readAgentSession()?.token !== expectedToken) return;
    setUser(loggedInUser);
    localStorage.setItem("eagleeye_user", JSON.stringify(loggedInUser));
    const nowStr = Date.now().toString();
    localStorage.setItem("eagleeye_login_time", nowStr);
    localStorage.setItem("eagleeye_last_active", nowStr);
  };

  const login = async (phone: string, password: string) => {
    const agent = await loginAgent(phone, password);
    await applyAgentProfile(agent, readAgentSession()!.token);
  };

  const logout = () => {
    voterControllerRef.current?.abort();
    voterQueryStateRef.current = { key: "", total: null, countedAt: 0, cursors: { 1: 0 } };
    setUser(null);
    void logoutAgent().catch(() =>
      toast.error("Signed out locally; server session could not be revoked."),
    );
  };

  useEffect(() => {
    let cancelled = false;
    const initialToken = readAgentSession()?.token;
    const restore = async () => {
      try {
        const agent = await restoreAgent();
        if (!cancelled && agent && initialToken && readAgentSession()?.token === initialToken)
          await applyAgentProfile(agent, initialToken);
      } catch {
        if (!cancelled && initialToken && readAgentSession()?.token === initialToken)
          setSessionRestoreFailed(true);
      } finally {
        if (!cancelled) setIsRestoringSession(false);
      }
    };
    void restore();
    const onSessionChange = () => {
      if (!readAgentSession()) setUser(null);
    };
    const onStorageChange = (event: StorageEvent) => {
      if (event.key === SESSION_KEY || event.key === null) window.location.reload();
    };
    window.addEventListener(SESSION_CHANGED_EVENT, onSessionChange);
    window.addEventListener("storage", onStorageChange);
    return () => {
      cancelled = true;
      window.removeEventListener(SESSION_CHANGED_EVENT, onSessionChange);
      window.removeEventListener("storage", onStorageChange);
    };
  }, []);

  const updateUser = async (updates: Partial<User>) => {
    if (user) {
      const newUser = { ...user, ...updates };
      setUser(newUser);
      localStorage.setItem("eagleeye_user", JSON.stringify(newUser));
      try {
        await writeAgent(user.id, {
          first_name: updates.firstName,
          last_name: updates.lastName,
          phone: updates.phone,
          profile_picture_url: updates.picture,
          bank_name: updates.bankName,
          account_name: updates.accountName,
          account_number: updates.accountNumber,
        });
      } catch (err) {
        console.error("Failed to update agent profile in db", err);
        setUser(user);
        localStorage.setItem("eagleeye_user", JSON.stringify(user));
        throw err;
      }
    }
  };

  const buildScopedRpcParams = (): Record<string, any> => {
    if (user?.role === "pu_agent" && (user?.lagosPollingUnitId || user?.puId)) {
      return { p_polling_unit_id: user.puId || user.lagosPollingUnitId };
    } else if (voterPuFilter) {
      return { p_polling_unit_id: voterPuFilter };
    } else if (voterWardFilter || (user?.role === "ward_admin" && user?.wardId)) {
      return { p_ward_id: voterWardFilter || user?.wardId };
    } else if (voterLgaFilter || (user?.role === "lga_admin" && user?.lgaId)) {
      return { p_lga_id: voterLgaFilter || user?.lgaId };
    } else if (user?.stateId) {
      return { p_state_id: user.stateId };
    }
    return {};
  };

  const updateVoterStatus = async (id: string, status: Voter["status"]) => {
    voterQueryStateRef.current.countedAt = 0;
    setVoters((prev) => prev.map((v) => (String(v.id) === String(id) ? { ...v, status } : v)));

    try {
      await supabase.from("voters").update({ status }).eq("id", id);
      const rpcParams = buildScopedRpcParams();
      const { data: stanceData } = await supabase.rpc("get_voter_status_counts", rpcParams);
      if (stanceData) {
        const stances = [
          { name: "ADC Supporter", count: 0 },
          { name: "Undecided", count: 0 },
          { name: "Opposition", count: 0 },
          { name: "Unreachable", count: 0 },
        ];
        let canvassed = 0;
        stanceData.forEach((row: any) => {
          const index = stances.findIndex((s) => s.name === row.status);
          if (index !== -1) stances[index].count = Number(row.count);
          if (row.status !== "Undecided") canvassed += Number(row.count);
        });

        setStats((prev) => ({
          ...prev,
          canvassing: {
            ...prev.canvassing,
            canvassed,
            stances,
          },
        }));
      }
    } catch (err) {
      console.error("Failed to update voter status", err);
    }
  };

  const updateVoterDetails = async (id: string, updates: Partial<Voter>) => {
    voterQueryStateRef.current.countedAt = 0;
    setVoters((prev) => prev.map((v) => (String(v.id) === String(id) ? { ...v, ...updates } : v)));

    try {
      const payload: any = {};
      if (updates.name !== undefined) {
        const parts = updates.name.trim().split(/\s+/);
        payload.first_name = parts[0] || "";
        payload.last_name = parts.slice(1).join(" ") || "";
      }
      if (updates.phone !== undefined) {
        payload.phone_number = updates.phone;
      }
      if (updates.dob !== undefined) {
        payload.dob = updates.dob;
      }
      if (updates.puId !== undefined) {
        payload.puid = updates.puId;
      }
      if (updates.status !== undefined) {
        payload.status = updates.status;
      }
      if (updates.notes !== undefined) {
        payload.notes = updates.notes;
      }

      if (Object.keys(payload).length > 0) {
        const { error } = await supabase.from("voters").update(payload).eq("id", parseInt(id, 10));
        if (error) throw error;

        // If status changed, refresh the stats
        if (updates.status !== undefined) {
          const rpcParams = buildScopedRpcParams();
          const { data: stanceData } = await supabase.rpc("get_voter_status_counts", rpcParams);
          if (stanceData) {
            const stances = [
              { name: "ADC Supporter", count: 0 },
              { name: "Undecided", count: 0 },
              { name: "Opposition", count: 0 },
              { name: "Unreachable", count: 0 },
            ];
            stanceData.forEach((row: any) => {
              const index = stances.findIndex((s) => s.name === row.status);
              if (index !== -1) stances[index].count = Number(row.count);
            });

            const { data: canvassedCountData } = await supabase.rpc(
              "get_canvassed_voters_count",
              rpcParams,
            );
            const canvassed = canvassedCountData !== null ? Number(canvassedCountData) : 0;

            setStats((prev) => ({
              ...prev,
              canvassing: {
                ...prev.canvassing,
                canvassed,
                stances,
              },
            }));
          }
        }
      }
    } catch (err) {
      console.error("Failed to update voter details", err);
      // Revert local state to keep sync
      await fetchVotersPage(votersPage);
      throw err;
    }
  };

  const logVoterContact = async (id: string, type: "whatsapp" | "sms" | "call") => {
    if (!user) return;
    const newLog = {
      type,
      agentId: user.id,
      agentName: user.name,
      timestamp: new Date().toISOString(),
    };

    setVoters((prev) =>
      prev.map((v) => {
        if (String(v.id) === String(id)) {
          const logs = v.contact_logs || [];
          return {
            ...v,
            contact_logs: [...logs, newLog],
          };
        }
        return v;
      }),
    );

    try {
      const { data: voterData } = await supabase
        .from("voters")
        .select("contact_logs")
        .eq("id", parseInt(id, 10))
        .single();

      const currentLogs = voterData?.contact_logs || [];
      const updatedLogs = [...currentLogs, newLog];

      const { error } = await supabase
        .from("voters")
        .update({ contact_logs: updatedLogs })
        .eq("id", parseInt(id, 10));

      if (error) throw error;

      // Refresh stats
      const rpcParams = buildScopedRpcParams();
      const { data: canvassedCountData } = await supabase.rpc(
        "get_canvassed_voters_count",
        rpcParams,
      );
      const canvassed = canvassedCountData !== null ? Number(canvassedCountData) : 0;

      setStats((prev) => ({
        ...prev,
        canvassing: {
          ...prev.canvassing,
          canvassed,
        },
      }));
    } catch (err) {
      console.error("Failed to log voter contact:", err);
    }
  };

  const addVoterNote = async (id: string, text: string) => {
    if (!user) return;
    const newNote: VoterNote = {
      text,
      agentId: user.id,
      agentName: user.name,
      createdAt: new Date().toISOString(),
    };

    setVoters((prev) =>
      prev.map((v) => {
        if (String(v.id) === String(id)) {
          return { ...v, notes: [...(v.notes || []), newNote] };
        }
        return v;
      }),
    );

    try {
      const targetVoter = voters.find((v) => String(v.id) === String(id));
      const updatedNotes = [...(targetVoter?.notes || []), newNote];
      const { error } = await supabase.from("voters").update({ notes: updatedNotes }).eq("id", id);
      if (error) throw error;
    } catch (err) {
      console.error("Failed to add note", err);
      // Revert optimistic update
      setVoters((prev) =>
        prev.map((v) => {
          if (String(v.id) === String(id)) {
            const target = prev.find((pv) => String(pv.id) === String(id));
            return {
              ...v,
              notes: target?.notes?.filter((n) => n.createdAt !== newNote.createdAt) || [],
            };
          }
          return v;
        }),
      );
      throw err;
    }
  };

  const submitResult = async (
    puId: string,
    electionId: string,
    data: any,
    imageFile: File | null,
    venueReading?: ResultVenueReading,
    pollingUnitReview?: string,
  ) => {
    try {
      const { data: existing, error: lookupError } = await supabase
        .from("election_results")
        .select("id")
        .eq("polling_units_id", puId)
        .eq("election_type", electionId)
        .limit(1);
      if (lookupError) throw lookupError;
      if (existing?.length) {
        throw Object.assign(
          new Error("A result already exists for this polling unit and election."),
          {
            code: "23505",
          },
        );
      }
      setStats((prev) => ({ ...prev, uploadProgress: 10 }));

      let imageUrl = null;
      if (imageFile) {
        setStats((prev) => ({ ...prev, uploadProgress: 30 }));
        const fileExt = imageFile.name.split(".").pop();
        const fileName = `${puId}-${electionId}-${Math.random().toString(36).substring(2, 10)}.${fileExt}`;
        const filePath = `results/${electionId}/${fileName}`;

        const { error: uploadError } = await supabase.storage
          .from("election-results")
          .upload(filePath, imageFile);

        if (uploadError) {
          throw uploadError;
        }

        const { data: publicUrlData } = supabase.storage
          .from("election-results")
          .getPublicUrl(filePath);

        imageUrl = publicUrlData.publicUrl;
      }

      setStats((prev) => ({ ...prev, uploadProgress: 60 }));

      // Follow the db column name patterns strictly
      const insertData = {
        polling_units_id: puId,
        election_type: electionId,
        results_json: data,
        total_valid: data.number_of_valid_votes,
        total_rejected: data.number_of_rejected_ballots,
        total_cast: data.total_votes_cast,
        image_url: imageUrl,
        agent_id: user?.id,
        tags: data.tags || [],
        status: data.status || "verified",
        state_id: user?.stateId,
        local_governments_id: data.local_government || user?.lgaId,
        wards_id: user?.wardId,
      };

      let venueStatus: ResultVenueStatus | undefined;
      if (pollingUnitReview) {
        const { data: savedStatus, error } = await supabase.rpc("submit_result_with_review", {
          p_result: insertData,
          p_review: pollingUnitReview,
          p_reading: imageUrl ? (venueReading ?? null) : null,
        });
        if (error) throw error;
        venueStatus = parseResultVenueStatus(savedStatus);
      } else if (user?.role === "pu_agent" && venueReading && imageUrl) {
        const { data: saved, error } = await supabase
          .from("election_results")
          .insert({ ...insertData, venue_reading: venueReading })
          .select("venue_status")
          .single();
        if (error) throw error;
        venueStatus = parseResultVenueStatus(saved.venue_status);
      } else {
        const { error } = await supabase.from("election_results").insert(insertData);
        if (error) throw error;
      }

      await refreshElectionStats();
      setStats((prev) => ({ ...prev, uploadProgress: 100 }));
      return venueStatus;
    } catch (error) {
      console.error("Error submitting result:", error);
      throw error;
    }
  };

  const deleteResult = async (id: string) => {
    if (
      !user ||
      (user.role !== "pu_agent" && !(import.meta.env.DEV && user.role === "national_admin"))
    ) {
      throw new Error("You cannot delete election results.");
    }
    const { data, error } = await supabase
      .from("election_results")
      .delete()
      .eq("id", id)
      .select("id");
    if (error) throw error;
    if (!data?.length)
      throw new Error("Result was not deleted. Check your access or refresh the page.");
    await refreshElectionStats();
  };

  const clearElectionResults = async (electionType: string) => {
    if (!import.meta.env.DEV || user?.role !== "national_admin") {
      throw new Error("Election clearing is available only to national admins in development.");
    }
    if (
      !["presidential", "senate", "house", "governorship", "state_house"].includes(electionType)
    ) {
      throw new Error("Invalid election type.");
    }
    const { error } = await supabase
      .from("election_results")
      .delete()
      .eq("election_type", electionType);
    if (error) throw error;
    await refreshElectionStats();
  };

  const analyzeResultImage = async (file: File, electionType: string): Promise<ResultAnalysis> => {
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
        throw new Error("Choose a JPEG, PNG, or WebP photo.");
      let scanFile: Blob = file;
      if (file.size > 3_000_000) {
        const bitmap = await createImageBitmap(file);
        try {
          for (const [maxSide, quality] of [
            [2200, 0.85],
            [1800, 0.75],
            [1400, 0.65],
          ]) {
            const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.round(bitmap.width * scale);
            canvas.height = Math.round(bitmap.height * scale);
            const context = canvas.getContext("2d");
            if (!context) throw new Error("Image processing is unavailable on this device.");
            context.fillStyle = "white";
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            const compressed = await new Promise<Blob | null>((resolve) =>
              canvas.toBlob(resolve, "image/jpeg", quality),
            );
            if (!compressed) throw new Error("Unable to prepare this photo for scanning.");
            scanFile = compressed;
            if (scanFile.size <= 3_000_000) break;
          }
        } finally {
          bitmap.close();
        }
      }
      if (scanFile.size > 3_000_000)
        throw new Error("This photo is too large to scan. Choose a smaller image.");
      const fileToBase64 = async (blob: Blob) => {
        return new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onloadend = () => {
            const base64Data = (reader.result as string).split(",")[1];
            if (base64Data) resolve(base64Data);
            else reject(new Error("Unable to read this photo."));
          };
          reader.onerror = () => reject(new Error("Unable to read this photo."));
          reader.readAsDataURL(blob);
        });
      };
      const token = readAgentSession()?.token;
      if (!token) throw new Error("Sign in before scanning a result.");
      const { data, error } = await supabase.functions.invoke<ResultAnalysis>("analyze-result", {
        headers: { "x-agent-session": token },
        body: {
          imageBase64: await fileToBase64(scanFile),
          mimeType: scanFile.type,
          electionType,
        },
        signal: AbortSignal.timeout(60_000),
      });
      if (error) {
        const details =
          error.context instanceof Response ? await error.context.json().catch(() => null) : null;
        throw new Error(details?.error || "Image analysis failed. Retry with the same photo.");
      }
      if (!data?.results) throw new Error("Image analysis returned no results. Retry this photo.");
      return data;
    } catch (err: any) {
      console.error("AI analysis failed:", err instanceof Error ? err.name : "UnknownError");
      throw err;
    }
  };

  const addAgent = async (agent: Omit<Agent, "id">) => {
    const locId = agent.locationId || "";

    // Use IDs from agent object (modal state) or parse from locId, forcing integer type conversion
    let stateId = agent.stateId
      ? parseInt(String(agent.stateId), 10)
      : locId.startsWith("state_")
        ? parseInt(locId.replace("state_", ""), 10)
        : null;
    let lgaId = agent.lgaId
      ? parseInt(String(agent.lgaId), 10)
      : locId.startsWith("lga_")
        ? parseInt(locId.replace("lga_", ""), 10)
        : null;
    let wardId = agent.wardId
      ? parseInt(String(agent.wardId), 10)
      : locId.startsWith("ward_")
        ? parseInt(locId.replace("ward_", ""), 10)
        : null;
    let puId = agent.puId
      ? parseInt(String(agent.puId), 10)
      : locId.startsWith("pu_")
        ? parseInt(locId.replace("pu_", ""), 10)
        : null;

    // Resolve parents from locations context if still missing
    const resolveParents = (targetId: string) => {
      let current = locations.find((l) => l.id === targetId);
      while (current && current.parentId) {
        const pid = current.parentId;
        if (pid.startsWith("state_") && !stateId) stateId = parseInt(pid.replace("state_", ""));
        if (pid.startsWith("lga_") && !lgaId) lgaId = parseInt(pid.replace("lga_", ""));
        if (pid.startsWith("ward_") && !wardId) wardId = parseInt(pid.replace("ward_", ""));
        current = locations.find((l) => l.id === pid);
      }
    };
    if (locId) resolveParents(locId);

    const jurisdictionType = locId.startsWith("pu_")
      ? "pu"
      : locId.startsWith("ward_")
        ? "ward"
        : locId.startsWith("lga_")
          ? "lga"
          : locId.startsWith("state_")
            ? "state"
            : "national";

    // Build DB record
    const dbRecord: any = {
      name: agent.name || `${agent.firstName || ""} ${agent.lastName || ""}`.trim(),
      first_name: agent.firstName || null,
      last_name: agent.lastName || null,
      phone: agent.phone,
      role: agent.role,
      status: "Active",
      jurisdiction_type: jurisdictionType,
      jurisdiction_id: locId,
      profile_picture_url: agent.picture || null,
      bank_name: agent.bankName || null,
      account_name: agent.accountName || null,
      account_number: agent.accountNumber || null,
      state_id: stateId,
      local_governments_id: lgaId,
      wards_id: wardId,
      polling_units_id: puId,
    };

    if (agent.password) {
      dbRecord.password = agent.password;
    }

    try {
      const data = await writeAgent(null, dbRecord);

      await refreshDeploymentStats();

      // Add to local state with server-assigned id
      setAgents((prev) => [
        ...prev,
        {
          ...agent,
          password: undefined,
          id: data.id,
          status: "active",
          locationId: locId,
          stateId,
          lgaId,
          wardId,
          puId,
        },
      ]);

      if (
        data.smsSubmission &&
        (data.smsSubmission.reference ||
          data.smsSubmission.status === "sent" ||
          data.smsSubmission.status === "pending")
      ) {
        toast.success(`Login credentials sent via SMS to ${agent.phone || "agent"}`);
      } else if (agent.password && agent.phone) {
        try {
          const firstName = String(agent.firstName || agent.name || "Agent").split(" ")[0];
          const resolvedStateName =
            (agent as any).stateName ||
            locations.find((l) => l.id === `state_${stateId}`)?.name ||
            null;
          const smsResult = await sendRegistrationSms({
            firstname: firstName,
            phone: agent.phone,
            password: agent.password,
            agentId: data.id,
            stateId,
            stateName: resolvedStateName,
          });
          if (
            smsResult.reference ||
            smsResult.status === "sent" ||
            smsResult.status === "pending"
          ) {
            toast.success(`Login credentials sent via SMS to ${agent.phone}`);
          } else {
            toast(`Agent registered. SMS status: ${smsResult.status}`);
          }
        } catch (smsErr: any) {
          console.error("[KudiSMS] Failed to send registration SMS:", smsErr);
          toast(`Agent registered, but SMS delivery failed: ${smsErr.message || "Provider error"}`);
        }
      } else if (data.smsSubmission) {
        const sms = data.smsSubmission;
        toast(`Agent registered. SMS ${sms.status}; check SMS configuration.`);
      }
    } catch (err: any) {
      console.error("Failed to add agent:", err);
      throw err;
    }
  };

  const updateAgent = async (id: string, updates: Partial<Agent>) => {
    try {
      const payload: any = {};
      if (updates.name !== undefined) payload.name = updates.name;
      if (updates.firstName !== undefined) payload.first_name = updates.firstName;
      if (updates.lastName !== undefined) payload.last_name = updates.lastName;
      if (updates.phone !== undefined) payload.phone = updates.phone;
      if (updates.role !== undefined) payload.role = updates.role;
      if (updates.status !== undefined) {
        payload.status = updates.status.charAt(0).toUpperCase() + updates.status.slice(1);
      }
      if (updates.picture !== undefined) payload.profile_picture_url = updates.picture;
      if (updates.bankName !== undefined) payload.bank_name = updates.bankName;
      if (updates.accountName !== undefined) payload.account_name = updates.accountName;
      if (updates.accountNumber !== undefined) payload.account_number = updates.accountNumber;
      if (updates.stateId !== undefined) payload.state_id = updates.stateId;
      if (updates.lgaId !== undefined) payload.local_governments_id = updates.lgaId;
      if (updates.wardId !== undefined) payload.wards_id = updates.wardId;
      if (updates.puId !== undefined) payload.polling_units_id = updates.puId;
      if (updates.locationId !== undefined) {
        payload.jurisdiction_id = updates.locationId;
        payload.jurisdiction_type = updates.locationId.startsWith("pu_")
          ? "pu"
          : updates.locationId.startsWith("ward_")
            ? "ward"
            : updates.locationId.startsWith("lga_")
              ? "lga"
              : updates.locationId.startsWith("state_")
                ? "state"
                : "national";
      }
      if (updates.password) {
        payload.password = updates.password;
      }

      if (Object.keys(payload).length > 0) {
        await writeAgent(id, payload);
        setAgents((prev) =>
          prev.map((a) => (a.id === id ? { ...a, ...updates, password: undefined } : a)),
        );
        await refreshDeploymentStats();
        await refreshAgentStats();
      }
    } catch (err) {
      console.error("Failed to update agent in db", err);
      throw err;
    }
  };

  const updateAgentStatus = async (id: string, status: Agent["status"]) => {
    try {
      const dbStatus = status.charAt(0).toUpperCase() + status.slice(1);
      await writeAgent(id, { status: dbStatus });
      setAgents((prev) => prev.map((a) => (a.id === id ? { ...a, status } : a)));
      await refreshDeploymentStats();
      await refreshAgentStats();
    } catch (err) {
      console.error("Failed to update agent status in db", err);
      throw err;
    }
  };

  const deleteAgent = async (id: string) => {
    if (!user) throw new Error("Authentication required");
    if (user.role !== "national_admin" && user.role !== "state_admin") {
      throw new Error("Only National and State Admins are authorized to delete agents.");
    }

    try {
      await deleteAgentApi(id);

      setAgents((prev) => prev.filter((a) => a.id !== id));
      await refreshDeploymentStats();
      await refreshAgentStats();
    } catch (err) {
      console.error("Failed to delete agent from db", err);
      throw err;
    }
  };

  const addLocation = (location: Omit<Location, "id">) => {
    setLocations((prev) => [
      ...prev,
      { ...location, id: "loc_" + Math.random().toString(36).substr(2, 9) },
    ]);
  };

  const updateLocation = (id: string, updates: Partial<Location>) => {
    setLocations((prev) => prev.map((l) => (l.id === id ? { ...l, ...updates } : l)));
  };

  const getDescendantLocations = (startLocationId: string): Location[] => {
    const result: Location[] = [];
    const queue = [startLocationId];

    // Include the start location itself
    const startLoc = locations.find((l) => l.id === startLocationId);
    if (startLoc) result.push(startLoc);

    while (queue.length > 0) {
      const currentId = queue.shift()!;
      const children = locations.filter((l) => l.parentId === currentId);
      result.push(...children);
      queue.push(...children.map((c) => c.id));
    }
    return result;
  };

  if (isRestoringSession)
    return (
      <main className="min-h-screen flex items-center justify-center" role="status">
        Checking your session…
      </main>
    );
  if (sessionRestoreFailed)
    return (
      <main className="min-h-screen flex flex-col items-center justify-center gap-4">
        <p role="alert">Unable to reconnect. Your sign-in has been saved.</p>
        <button type="button" onClick={() => window.location.reload()}>
          Try again
        </button>
        <button
          type="button"
          onClick={() => {
            setSessionRestoreFailed(false);
            logout();
          }}
        >
          Sign out
        </button>
      </main>
    );

  return (
    <AppContext.Provider
      value={{
        user,
        locations,
        agents,
        voters,
        stats,
        isMockMode,
        activeElectionGroup,
        totalVotersCount,
        voterTotalCount,
        isLoadingVoterCount,
        voterCountError,
        voterHasNextPage,
        voterLoadedCount,
        voterSearchLatencyMs,
        voterLoadError,
        electionResults,
        votersPage,
        isLoadingVoters,
        fetchVotersPage,
        voterStateFilter,
        setVoterStateFilter,
        voterLgaFilter,
        setVoterLgaFilter,
        voterWardFilter,
        setVoterWardFilter,
        voterPuFilter,
        setVoterPuFilter,
        login,
        logout,
        updateUser,
        updateVoterStatus,
        updateVoterDetails,
        logVoterContact,
        addVoterNote,
        submitResult,
        deleteResult,
        clearElectionResults,
        refreshElectionStats,
        toggleMockMode,
        endAllMockElections,
        setActiveElectionGroup,
        addAgent,
        updateAgent,
        updateAgentStatus,
        deleteAgent,
        addLocation,
        updateLocation,
        getDescendantLocations,
        analyzeResultImage,
        refreshDeploymentStats,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (context === undefined) {
    throw new Error("useApp must be used within an AppProvider");
  }
  return context;
}
