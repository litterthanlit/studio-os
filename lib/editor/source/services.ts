/** Sign-in and live data come from someone else's servers, which a sealed page can't reach. Their own packages stop the
 *  whole page without them. These draw what a visitor who isn't signed in sees while the data is still on its way, so
 *  the page around them opens. Nothing here signs anyone in or makes up data. */

const convex = `
import {createElement, Fragment} from "react";
const never = () => new Promise(() => {}), idle = () => {}, off = () => idle;
const within = ({children}) => createElement(Fragment, null, children), nothing = () => null;
const act = Object.assign(never, {withOptimisticUpdate: () => act});
export class ConvexReactClient {
  constructor(url) { this.url = url || "https://studio.invalid"; }
  setAuth() {} clearAuth() {} prewarmQuery() {} async close() {}
  query() { return never(); } mutation() { return never(); } action() { return never(); }
  watchQuery() { return {onUpdate: off, localQueryResult: idle, journal: idle}; }
  connectionState() { return state; } subscribeToConnectionState() { return idle; }
}
const state = {hasInflightRequests: false, isWebSocketConnected: false, timeOfOldestInflightRequest: null, hasEverConnected: false, connectionCount: 0, connectionRetries: 0, inflightMutations: 0, inflightActions: 0};
const client = new ConvexReactClient(), pages = {results: [], status: "LoadingFirstPage", isLoading: true, loadMore: idle};
const auth = {isLoading: false, isAuthenticated: false};
export {within as ConvexProvider, within as ConvexProviderWithAuth, within as ConvexProviderWithClerk, within as Unauthenticated, nothing as Authenticated, nothing as AuthLoading};
export const useConvex = () => client, useConvexAuth = () => auth, useConvexConnectionState = () => state;
export const useQuery = () => undefined, usePaginatedQuery = () => pages, useMutation = () => act, useAction = () => act;
export const useQueries = asked => Object.fromEntries(Object.keys(asked).map(key => [key, undefined]));
`;

const clerk = `
import {createElement, Fragment, isValidElement} from "react";
const never = () => new Promise(() => {}), idle = () => {}, no = () => false, off = () => idle;
const within = ({children}) => createElement(Fragment, null, typeof children === "function" ? children({}) : children), nothing = () => null;
const otherwise = ({fallback}) => fallback ?? null;
const form = what => () => createElement("div", {style: {boxSizing: "border-box", width: 400, maxWidth: "100%", minHeight: 320, margin: "0 auto", padding: 24, display: "grid", placeItems: "center", textAlign: "center",
  border: "1px dashed #8a8a8a", borderRadius: 12, background: "#f6f6f6", color: "#555", font: "14px/1.5 system-ui, sans-serif"}}, "Clerk draws " + what + " here on your site");
const button = words => ({children}) => isValidElement(children) ? children : createElement("button", {type: "button"}, children ?? words);
const auth = {isLoaded: true, isSignedIn: false, userId: null, sessionId: null, sessionClaims: null, actor: null, orgId: null, orgRole: null, orgSlug: null, has: no, getToken: async () => null, signOut: async () => {}};
const clerk = {loaded: true, isSignedIn: false, user: null, session: null, organization: null, client: {sessions: [], signedInSessions: []}, addListener: off, signOut: async () => {}, setActive: never,
  ...Object.fromEntries(["SignIn", "SignUp", "UserProfile", "OrganizationProfile", "CreateOrganization", "Waitlist"].flatMap(it => [["open" + it, idle], ["close" + it, idle]])),
  ...Object.fromEntries(["SignIn", "SignUp", "UserProfile", "AfterSignOut"].flatMap(it => [["redirectTo" + it, never], ["build" + it + "Url", () => "#"]]))};
const attempt = new Proxy({status: null}, {get: (it, key) => key in it || typeof key === "symbol" || key === "then" ? it[key] : never});
const list = {data: [], count: 0, isLoading: false, isFetching: false, hasNextPage: false, hasPreviousPage: false, fetchNext: idle, fetchPrevious: idle, revalidate: never};
const step = {isLoaded: true, setActive: never, errors: {fields: {}, raw: null, global: null}, fetchStatus: "idle"};
export {within as ClerkProvider, within as SignedOut, within as ClerkLoaded, within as ClerkFailed, within as ClerkDegraded, nothing as SignedIn, nothing as ClerkLoading, otherwise as Protect};
export {nothing as UserButton, nothing as UserAvatar, nothing as OrganizationSwitcher, nothing as GoogleOneTap, nothing as RedirectToSignIn, nothing as RedirectToSignUp, nothing as RedirectToTasks, nothing as RedirectToUserProfile, nothing as AuthenticateWithRedirectCallback};
export const Show = ({when, children, fallback}) => when === "signed-out" ? within({children}) : fallback ?? null;
export const SignIn = form("its sign-in form"), SignUp = form("its sign-up form"), UserProfile = form("the profile page"), OrganizationProfile = form("the organization page"),
  CreateOrganization = form("its new organization form"), OrganizationList = form("the organization list"), Waitlist = form("its waitlist form"), PricingTable = form("the pricing table");
export const SignInButton = button("Sign in"), SignUpButton = button("Sign up"), SignOutButton = button("Sign out"), SignInWithMetamaskButton = button("Sign in with Metamask");
export const useAuth = () => auth, useClerk = () => clerk, useUser = () => ({isLoaded: true, isSignedIn: false, user: null}), useSession = () => ({isLoaded: true, isSignedIn: false, session: null});
export const useSessionList = () => ({isLoaded: true, sessions: [], setActive: never}), useOrganization = () => ({isLoaded: true, organization: null, membership: null});
export const useOrganizationList = () => ({isLoaded: true, setActive: never, createOrganization: never, userMemberships: list, userInvitations: list, userSuggestions: list});
export const useSignIn = () => ({...step, signIn: attempt}), useSignUp = () => ({...step, signUp: attempt}), useReverification = act => act;
`;

const services = { convex, clerk };
const serviceOf = (name: string) => /^convex\/react(?:-clerk)?$/.test(name) ? "convex" : /^@clerk\/(?:nextjs|react|clerk-react)$/.test(name) ? "clerk" : undefined;

type Context = { resolve(id: string, importer?: string, options?: { skipSelf: boolean }): Promise<{ id: string } | null> };
const HERE = "studio-service:";

/** Puts the drawings above where the packages were. Anything else a package exports still comes from the package. */
export const quietServices = {
  name: "studio-services", enforce: "pre" as const,
  async resolveId(this: Context, id: string, importer?: string) {
    if (id.startsWith("\0" + HERE)) return id;
    const service = serviceOf(id);
    if (!service || importer?.startsWith("\0" + HERE)) return;
    const real = await this.resolve(id, importer, { skipSelf: true });
    return real && "\0" + HERE + service + ":" + real.id;
  },
  load(id: string) {
    if (!id.startsWith("\0" + HERE)) return;
    const [, service, ...real] = id.split(":");
    return `export * from ${JSON.stringify(real.join(":"))};\n${services[service as keyof typeof services]}`;
  },
};

/** What a page looks like here because of the services its code uses, in the words a card has room for. */
export function quietNote(sources: string[]) {
  let data = false;
  for (const source of sources) for (const [, names, from] of source.matchAll(/^import\s*\{([^}]*)\}\s*from\s*["']([^"'\n]+)["']/gm)) {
    const service = serviceOf(from);
    if (service === "clerk" || (service && /\b(?:useConvexAuth|(?:Una|A)uthenticated)\b/.test(names))) return "Opens signed out";
    data ||= !!service && /\buse(?:Paginated)?Quer(?:y|ies)\b/.test(names);
  }
  return data ? "Opens without live data" : undefined;
}
