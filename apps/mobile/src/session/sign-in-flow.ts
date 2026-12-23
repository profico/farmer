import {
	type DeviceCode,
	FarmerClient,
	pollForToken,
	requestDeviceCode,
	type SignInMethod,
} from "@farmer/api-client";
import * as WebBrowser from "expo-web-browser";
import { type RefObject, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

import { transportFor } from "../api/transport";
import { API_TOKEN_PREFIX } from "./credential";
import {
	type SignInOutcome,
	signInWithPassword,
	signInWithProvider,
} from "./provider-sign-in";
import { useSession } from "./session";

export const openApproval = (url: string) =>
	WebBrowser.openBrowserAsync(url, {
		// Android: a Custom Tab in the app's own task, so Back returns here.
		createTask: false,
		showTitle: true,
	}).catch(() => undefined);

/** The sign-in that runs. Android shows the spinner in its button. */
export type SignInAction =
	| `provider:${string}`
	| "password"
	| "browser"
	| "token";

/** The number of the newest attempt of all sign-in screens: a screen can stay
 *  mounted under a newer one. */
let latest = 0;

/** What the sign-in handlers read and set. `attempt` is the number of the
 *  screen's own attempt, or 0 after a cancel or leaving the screen. */
type Flow = {
	server: string;
	signIn: (server: string, token: string) => Promise<void>;
	attempt: RefObject<number>;
	setCode: (code: DeviceCode | null) => void;
	setRunning: (running: SignInAction | null) => void;
	setError: (message: string | null) => void;
};

const cancel = (flow: Flow) => {
	flow.attempt.current = 0;
	flow.setCode(null);
	flow.setRunning(null);
};

const begin = (flow: Flow, running: SignInAction) => {
	latest += 1;
	flow.attempt.current = latest;
	flow.setRunning(running);
	return latest;
};

const isCurrent = (flow: Flow, mine: number) =>
	mine === latest && mine === flow.attempt.current;

/** Ends an attempt that is no longer current. It resets the screen only when
 *  another screen replaced it. */
const drop = (flow: Flow, mine: number) => {
	if (flow.attempt.current === mine) cancel(flow);
};

const fail = (flow: Flow, mine: number, failure: Error) => {
	if (!isCurrent(flow, mine)) {
		drop(flow, mine);
		return;
	}
	cancel(flow);
	flow.setError(failure.message);
};

/** Checks a token with `GET /me`, then keeps it. */
const finish = async (flow: Flow, mine: number, candidate: string) => {
	await new FarmerClient(transportFor(flow.server), candidate).me();
	if (!isCurrent(flow, mine)) {
		drop(flow, mine);
		return;
	}
	await flow.signIn(flow.server, candidate);
};

/** Finish, and show a failure on the screen. */
const finishOrFail = async (flow: Flow, mine: number, candidate: string) => {
	try {
		await finish(flow, mine, candidate);
	} catch (failure) {
		fail(
			flow,
			mine,
			failure instanceof Error ? failure : new Error(String(failure)),
		);
	}
};

/** The end of a provider or a password sign-in. */
const settle = async (flow: Flow, mine: number, outcome: SignInOutcome) => {
	if (!isCurrent(flow, mine)) {
		drop(flow, mine);
		return;
	}
	if (outcome.kind === "cancelled") {
		flow.setRunning(null);
		return;
	}
	if (outcome.kind === "error") {
		flow.setError(outcome.message);
		flow.setRunning(null);
		return;
	}
	await finishOrFail(flow, mine, outcome.token);
};

const withProvider = async (flow: Flow, method: SignInMethod) => {
	flow.setError(null);
	const mine = begin(flow, `provider:${method.id}`);
	await settle(flow, mine, await signInWithProvider(flow.server, method));
};

const withPassword = async (flow: Flow, email: string, password: string) => {
	flow.setError(null);
	if (!email.trim() || !password) {
		flow.setError("Enter your email and your password.");
		return;
	}
	const mine = begin(flow, "password");
	await settle(
		flow,
		mine,
		await signInWithPassword(flow.server, email.trim(), password),
	);
};

const withBrowser = async (flow: Flow) => {
	flow.setError(null);
	const mine = begin(flow, "browser");
	const transport = transportFor(flow.server);
	try {
		const started = await requestDeviceCode(transport);
		if (!isCurrent(flow, mine)) {
			drop(flow, mine);
			return;
		}
		flow.setCode(started);
		void openApproval(started.verificationUriComplete);
		// On Android the app's timers pause while the Custom Tab is in
		// front, so this poll runs again as soon as the person comes back.
		const approved = await pollForToken(transport, started, {
			now: Date.now,
			cancelled: () => !isCurrent(flow, mine),
		});
		if (!approved) {
			drop(flow, mine);
			return;
		}
		if (Platform.OS === "ios") {
			await WebBrowser.dismissBrowser().catch(() => undefined);
		}
		await finish(flow, mine, approved);
	} catch (failure) {
		fail(
			flow,
			mine,
			failure instanceof Error ? failure : new Error(String(failure)),
		);
	}
};

const withToken = async (flow: Flow, token: string) => {
	const candidate = token.trim();
	flow.setError(null);
	if (!candidate.startsWith(API_TOKEN_PREFIX)) {
		flow.setError(`An API token starts with ${API_TOKEN_PREFIX}.`);
		return;
	}
	await finishOrFail(flow, begin(flow, "token"), candidate);
};

/** The state of the sign-in screen, and the ways to sign in. */
export const useSignInFlow = (server: string) => {
	const { signIn } = useSession();
	const [code, setCode] = useState<DeviceCode | null>(null);
	const [running, setRunning] = useState<SignInAction | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [token, setToken] = useState("");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const attempt = useRef(0);

	useEffect(() => {
		// A new screen ends the attempts of the screens before it.
		latest += 1;
		return () => {
			attempt.current = 0;
		};
	}, []);

	const flow: Flow = {
		server,
		signIn,
		attempt,
		setCode,
		setRunning,
		setError,
	};
	return {
		code,
		busy: running !== null,
		running,
		error,
		token,
		setToken,
		email,
		setEmail,
		password,
		setPassword,
		withProvider: (method: SignInMethod) => withProvider(flow, method),
		withPassword: () => withPassword(flow, email, password),
		withBrowser: () => withBrowser(flow),
		withToken: () => withToken(flow, token),
		cancel: () => cancel(flow),
	};
};

export type SignInFlow = ReturnType<typeof useSignInFlow>;
