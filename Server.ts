import * as express from "express";
import * as http from "http";
import { Application, Request, Response } from "express";
import { getCookies, generateUUID, sha256, readConfig, config } from "./Lib";
import { readFileSync, writeFileSync } from "fs";
import * as webpush from "web-push";

// #region types
type sessionType = {
    userIndex: number,
    expiration: number,
    ip: string,
    platform: string,
    endpoint: string|undefined,
    auth: string|undefined,
    p256dh: string|undefined,
    last_active: number,
    active: boolean
};
type notificationSubType = {
    type: "webpush",
    endpoint: string,
    keys: {
        auth: string,
        p256dh: string
    }
};
type userType = {
    email: string,
    username: string,
    pass_hash: string
};
type logType = {
    id: string,
    type: "AUTH",
    from: number,
    to: number,
    time: number,
    data: {
        reason: string,
        state: number,
        expiration: number,
        fromIp: sessionType["ip"],
        toIp: sessionType["ip"]
    }
}|{
    id: string,
    type: "SC",
    from: number,
    to: number,
    time: number,
    data: {
        ES: string,
        seed_hash: string
    }
}|{
    id: string,
    type: "MSG",
    from: number,
    to: number,
    time: number,
    data: {
        state: number,
        EM: string,
        HP: string,
        P: string
    }
};
// #endregion types

// #region reading database and config
const dbFilePath: string = __dirname + "/database.json";
const db: any = JSON.parse(readFileSync(dbFilePath).toString() || "{}");
db.sessions ||= {};
db.users ||= [];
db.userLink ||= [];
db.seedHashTable ||= [];
db.logs ||= [];
// helper to save db file
function saveDb() {
    writeFileSync(dbFilePath, JSON.stringify(db, undefined, "    "));
}
saveDb();

var sessionIds: any = Object.keys(db.sessions);
var usernameToSessionId: any = {};
var userIndexByName: any = {};
var userIndexByEmail: any = {};
Object.keys(db.sessions).forEach((id: string) => {
    const username: string = db.sessions[id].username;
    usernameToSessionId[username] = id;
});
function validateSession(req: Request, res: Response): boolean {
    const cookies: {[key: string]: string} = getCookies(req);
    const sessionId: string = cookies[sessionIdCookieName];
    if (sessionId == undefined) return false;
    const session: sessionType = db.sessions[sessionId];
    if (session == undefined) { res.clearCookie(sessionIdCookieName); return false; }
    /* const platform: string = ((req.headers["sec-ch-ua-platform"] as string|undefined) || "none");
    if (session.platform != platform) {
        console.log(session.platform + " != " + platform); res.clearCookie(sessionIdCookieName);
        return false;
    } */
    if (!session.active) {
        db.sessions[sessionId].active = true;
        saveDb();
        // notify friends
        const userIndex: number = session.userIndex;
        for (let i = 0; i < db.userLink.length; i++) {
            const link: [number, number] = db.userLink[i];
            if (link[1] == userIndex) {
                const friendsSessionId: string = usernameToSessionId[getUsernameByUserIndex(link[0])];
                if (friendsSessionId == undefined) continue;// user is not logged in
                if (!getSessionActive(friendsSessionId)) continue;// user is not online
                reloadUser(getUsernameByUserIndex(link[0]));
            }
        }
    }
    return true;
}
for (let i = 0; i < db.users.length; i++) {
    const user = db.users[i];
    userIndexByName[user.username] = i;
    userIndexByEmail[user.email] = i;
}

function setSessionNotifs(sessionId: string, endpoint: string, auth: any, p256dh: any) {
    // "UPDATE sessions SET endpoint = " + endpoint + ", auth = " + auth + ", p256dh = " + p256dh + " WHERE id = " + sessionId
    db.sessions[sessionId].endpoint = endpoint;
    db.sessions[sessionId].auth = auth;
    db.sessions[sessionId].p256dh = p256dh;
    saveDb();
}
function getSessionActive(sessionId: string): boolean {
    // "SELECT active FROM session WHERE id = " + sessionId
    return db.sessions[sessionId].active;
}
function setSessionActive(sessionId: string, value: boolean): void {
    // "UPDATE sessions SET active = " + value + " WHERE id = " + sessionId
    db.sessions[sessionId].active = value;
    saveDb();
}
function setOldSessionsInactive(): void {
    // "UPDATE sessions SET active = " + value + " WHERE id = " + sessionId AND last_active < " + inactiveTime
    const inactiveTime: number = (new Date()).getTime() - 3000;
    for (let i = 0; i < sessionIds.length; i++) {
        const sessionId: string = sessionIds[i];
        const session: sessionType = db.sessions[sessionId];
        if (session.last_active && (session.last_active < inactiveTime)) {
            setSessionActive(sessionId, false);
            reloadFriends(session.userIndex);// idk how to implement this with MySql
        }
    }
    saveDb();
}
function getUsernameByUserIndex(userIndex: number): string {
    // "SELECT username FROM users WHERE id = " + userIndex
    return db.users[userIndex].username;
}
function getUserIndexByUsername(username: string): number {
    // "SELECT id FROM users WHERE username = \"" + username + "\""
    return userIndexByName[username];
}
function getEmailByUserIndex(userIndex: number): string {
    // "SELECT email FROM users WHERE id = " + userIndex
    return db.users[userIndex].email;
}
function getUserIndexByEmail(email: string): number {
    // "SELECT id FROM users WHERE email = \"" + email + "\""
    return userIndexByEmail[email];
}
function getUsernameBySessionId(sessionId: string): string {
    // "SELECT user_id FROM sessions WHERE id = " + sessionId
    // "SELECT username FROM users WHERE id = " + user_id
    return db.sessions[sessionId].username;
}
function getPassHashByUserIndex(userIndex: number): string {
    // "SELECT pass_hash FROM users WHERE id = " + userIndex
    return (db.users[userIndex] ?? {}).pass_hash;
}
function setPassHashByUserIndex(userIndex: number, pass_hash: string): void {
    // "UPDATE users SET pass_hash = " + pass_hash + " WHERE id = " + userIndex
    if (db.users[userIndex] != undefined)
        db.users[userIndex].pass_hash = pass_hash;
}
function getUpdatesByUsername(username: string): any {
    // "SELECT * FROM updates WHERE username = \"" + username + "\""
    return (updates[username] ?? []);
}
function addUpdatesForUser(username: string, update: any): void {
    // "INSERT INTO updates (username, update) VALUES (\"" + username + "\", " + JSON.stringify(update) + ")"
    updates[username] ??= [];
    updates[username].push(update);
}
function clearUpdatesForUser(username: string): void {
    // "DELETE FROM updates WHERE username = \"" + username + "\""
    updates[username] = [];
}
function getUserData(userIndex: number): any {
    let relevantLogs: any[] = [];
    for (let i = 0; i < db.logs.length; i++) {
        const log = db.logs[i];
        if ((log.from === userIndex) || (log.to === userIndex))
            relevantLogs.push({ ...log, from: db.users[log.from].username, to: db.users[log.to].username });
    }
    let friends_list_ids: number[] = [];
    db.userLink.forEach((link: [number, number]) => {
        if (link[0] === userIndex)
            friends_list_ids[link[1]] = (friends_list_ids[link[1]] ?? 0) | 1;
        if (link[1] === userIndex)
            friends_list_ids[link[0]] = (friends_list_ids[link[0]] ?? 0) | 2;
    });
    let friends_list: string[] = [];
    let online_list: (boolean|undefined)[] = [];
    friends_list_ids.forEach((state: number, friendId: number) => {
        if (state === undefined) return;
        friends_list.push(getUsernameByUserIndex(friendId));
        if (state === 3) {
            const id = usernameToSessionId[getUsernameByUserIndex(friendId)];
            if (id == undefined) online_list.push(false);
            else online_list.push(getSessionActive(id));
        } else online_list.push(undefined);
    });
    return { friends_list, online_list, relevantLogs };
}
function getUserSessionIp(sessionId: string): string {
    // "SELECT ip FROM sessions WHERE id = " + sessionId
    return db.sessions[sessionId].ip;
}
function getSeedHashes(userIndexA: number, userIndexB: number): [ string, string, number, number ] {
    // "SELECT hash1, hash2, status1, status2 FROM seed_hash_table WHERE UserId1 = \"" + userIndexA + "\" AND UserId2 = \"" + userIndexB + "\"
    return (db.seedHashTable[userIndexA] ?? [])[userIndexB] ?? [ "", "", 0, 0 ];
}
function setSeedHashes(userIndexA: number, userIndexB: number, value: [ string, string, number, number ]): void {
    // INSERT IGNORE INTO seed_hash_table (UserId1, UserId2, hash1, hash2, status1, status2) VALUES (" + userIndexA + ", " + userIndexB + ", \"" + value[0] + "\"", \"" + value[1] + "\", " + value[2] + ", " + value[3] + ")
    db.seedHashTable[userIndexA] ??= [];
    db.seedHashTable[userIndexA][userIndexB] = value;
}
function createUser(username: string, email: string, pass_hash: string): void {
    // INSERT INTO users (email, username, pass_hash) VALUES (\"" + username + "\", \"" + email + "\", \"" + pass_hash + "\"")
    userIndexByName[username] = db.users.length;
    userIndexByEmail[email] = db.users.length;
    db.users.push({
        username,
        email,
        pass_hash
    });
    saveDb();
}
function createUserLink(userIndexA: number, userIndexB: number) {
    // INSERT INTO user_link (UserId1, UserId2) VALUES (" + userIndexA + ", " + userIndexB + ")
    db.userLink.push([ userIndexA, userIndexB ]);
    saveDb();
}
function removeUserLink(userIndexA: number, userIndexB: number): boolean {
    // DELETE FROM user_link WHERE UserId1 = " + userIndexA + " AND UserId2 = " + userIndexB
    let startLen = db.userLink.length;
    db.userLink = db.userLink.filter((i: number, j: number) => ((i != userIndexA) || (j != userIndexB)));
    return (db.userLink.length != startLen);
}
function getAreFriends(userIndexA: number, userIndexB: number): boolean {
    // SELECT UserId1, UserId2 FROM user_link WHERE (UserId1 = " + userIndexA + " AND UserId2 = " + userIndexB) OR (UserId1 = " + userIndexA + " AND UserId2 = " + userIndexB)
    let areFriends: number = 0;
    for (let i = 0; i < db.userLink.length; i++) {
        const link = db.userLink[i];
        if ((link[0] == userIndexA) && (link[1] == userIndexB)) areFriends |= 1;
        if ((link[1] == userIndexA) && (link[0] == userIndexB)) areFriends |= 2;
    }
    return areFriends === 3;
}
function reloadFriends(userIndex: number) {
    for (let i = 0; i < db.userLink.length; i++) {
        const link: [number, number] = db.userLink[i];
        if (link[1] == userIndex) {
            const friendsSessionId: string = usernameToSessionId[getUsernameByUserIndex(link[0])];
            if (friendsSessionId == undefined) continue;// user is not logged in
            const friendsSession: sessionType = db.sessions[friendsSessionId];
            if (!friendsSession.active) continue;// user is not online
            reloadUser(getUsernameByUserIndex(link[0]));
        }
    }
}
function createSession(username: string, ip: string, platform: string): string {
    // "DELETE FROM sessions WHERE username = \"" + username + "\""
    // delete old session
    const oldSessionId: string|undefined = usernameToSessionId[username];
    if (oldSessionId != undefined) {
        delete usernameToSessionId[username];
        delete db.sessions[oldSessionId];
    }
    // const userIndex = getUserIndexByUsername(username);
    // "INSERT INTO sessions (user_id, expiration, ip, platform, endpoint, auth, p256dh, last_active, active) VALUES (" + userIndex + ", " + expiration", \"" + ip + "\", \"" + platform + "\", \"\", \"\", \"\", 0, true)"
    // create a session
    const sessionId: string = generateUUID();
    usernameToSessionId[username] = sessionId;
    db.sessions[sessionId] = {
        username: username,
        expiration: (new Date()).getTime() + SESSION_LENGTH,
        ip,
        platform,
        endpoint: undefined,
        auth: undefined,
        p256dh: undefined,
        last_active: 0,
        active: true
    };
    saveDb();
    return sessionId;
}
function endSession(sessionId: string, username?: string) {
    if (username != undefined) {
        if (db.sessions[sessionId] != undefined) {
            delete db.sessions[sessionId];
            delete usernameToSessionId[username];
            sessionIds = Object.keys(db.sessions);
            saveDb();
            reloadFriends(getUserIndexByUsername(username));
            return true;
        }
        return false;
    } else {
        if (db.sessions[sessionId] != undefined) {
            username = db.sessions[sessionId].username;
            delete db.sessions[sessionId];
            delete usernameToSessionId[username!];
            sessionIds = Object.keys(db.sessions);
            saveDb();
            reloadFriends(getUserIndexByUsername(username!));
            return true;
        }
        return false;
    }
}

// #region log functions
function createMSGlog(fromUserIndex: number, toUserIndex: number, EM: any): void {
    const time: number = (new Date()).getTime();
    const msgId: string = generateUUID();
    db.logs.push({
        id: msgId,
        type: "MSG",
        from: fromUserIndex,
        to: toUserIndex,
        time,
        data: {
            state: 0,
            EM,
            HP: "",
            P: ""
        }
    });
    saveDb();
}
function updateMSGlog1(id: string): boolean {
    for (let i = 0; i < db.logs.length; i++) {
        const log = db.logs[i];
        if (log.type !== "MSG") continue;
        if (log.id !== id) continue;
        if (log.data.state !== 0) break;// log is in the wrong state
        // update log
        (db.logs[i].data as { state: number, EM: string, HP: string, P: string }).state = 1;
        saveDb();
        return true;
    }
    return false;
}
function updateMSGlog2(id: string, HP: any): [boolean, string] {
    for (let i = 0; i < db.logs.length; i++) {
        const log = db.logs[i];
        if (log.type !== "MSG") continue;
        if (log.id !== id) continue;
        if (log.data.state !== 1) break;// log is in the wrong state
        (db.logs[i].data as { state: number, EM: string, HP: string, P: string }).state = 2;
        (db.logs[i].data as { state: number, EM: string, HP: string, P: string }).HP = HP;
        saveDb();
        return [ true, db.logs[i].data.EM! ];
    }
    return [ false, "" ];
}
function updateMSGlog3(id: string, P: any): boolean {
    for (let i = 0; i < db.logs.length; i++) {
        const log = db.logs[i];
        if (log.type !== "MSG") continue;
        if (log.id !== id) continue;
        if (log.data.state !== 2) break;// log is in the wrong state
        (db.logs[i].data as { state: number, EM: string, HP: string, P: string }).state = 3;
        (db.logs[i].data as { state: number, EM: string, HP: string, P: string }).P = P;
        saveDb();
        return true;
    }
    return false;
}
function hasActiveAUTHlog(fromUserIndex: number, toUserIndex: Number): boolean {
    const time: number = (new Date()).getTime();
    for (let i = 0; i < db.logs.length; i++) {
        const log = db.logs[i];
        if (log.type !== "AUTH") continue;// log isnt for the intended users
        if (log.data.expiration <= time) continue;// log has expired
        if (log.from !== fromUserIndex) continue;// log isnt for the intended users
        if (log.to !== toUserIndex) continue;// log isnt for the intended users
        return true;
    }
    return false;
}
function createAUTHlog(fromUserIndex: number, toUserIndex: number, fromIp: string): void {
    const time: number = (new Date()).getTime();
    const msgId: string = generateUUID();
    db.logs.push({
        id: msgId,
        type: "AUTH",
        from: fromUserIndex,
        to: toUserIndex,
        time,
        data: {
            reason: "",
            state: 0,
            expiration: time + AUTHENTICATION_LENGTH,
            fromIp: fromIp,
            toIp: ""
        }
    });
    saveDb();
}
function updateAUTHlog1(fromUserIndex: number, toUserIndex: number, toIp: string): boolean {
    const time: number = (new Date()).getTime();
    for (let i = 0; i < db.logs.length; i++) {
        const log = db.logs[i];
        if (log.type !== "AUTH") continue;// log isnt for the intended users
        if (log.data.expiration <= time) continue;// log has expired
        if (log.from !== fromUserIndex) continue;// log isnt for the intended users
        if (log.to !== toUserIndex) continue;// log isnt for the intended users
        if (log.data.state !== 0) break;// log is in the wrong state
        // update log
        (db.logs[i].data as { reason: string, state: number, expiration: number, fromIp: string, toIp: string }).state = 1;
        (db.logs[i].data as { reason: string, state: number, expiration: number, fromIp: string, toIp: string }).toIp = toIp;
        saveDb();
        return true;
    }
    return false;
}
function updateAUTHlog2(fromUserIndex: number, toUserIndex: number): boolean {
    const time: number = (new Date()).getTime();
    for (let i = 0; i < db.logs.length; i++) {
        const log = db.logs[i];
        if (log.type !== "AUTH") continue;// log isnt for the intended users
        if (log.data.expiration <= time) continue;// log has expired
        if (log.from !== fromUserIndex) continue;// log isnt for the intended users
        if (log.to !== toUserIndex) continue;// log isnt for the intended users
        if (log.data.state !== 1) break;// log is in the wrong state
        (db.logs[i].data as { reason: string, state: number, expiration: number, fromIp: string, toIp: string }).state = 2;
        (db.logs[i].data as { reason: string, state: number, expiration: number, fromIp: string, toIp: string }).expiration = (new Date()).getTime() - 1000;
        saveDb();
        return true;
    }
    return false;
}
function createSClog(userIndex: number, ES: any, seed_hash: any): void {
    const time: number = (new Date()).getTime();
    const msgId: string = generateUUID();
    db.logs.push({
        id: msgId,
        type: "SC",
        from: userIndex,
        to: userIndex,
        time,
        data: { ES, seed_hash }
    });
    saveDb();
}
// #endregion log functions

readConfig();
const port: number = Number(config.ports.main);
const SESSION_LENGTH: number = Number(config.session.length);
const sessionIdCookieName: string = config.session.cookie_name;
const AUTHENTICATION_LENGTH: number = Number(config.authentication.length);
// #endregion reading database

// #region webpush
const publicKey: string = readFileSync("public-key.txt").toString();
const privateKey: string = readFileSync("private-key.txt").toString();
webpush.setVapidDetails("mailto:curse@simpsoncentral.com", publicKey, privateKey);
function pushUser(session: sessionType, data: any): Promise<boolean> {
    return new Promise((resolve) => {
        if (session == undefined) { console.log("User not found."); return; }
        if (session.endpoint == undefined) { console.log("User has not subbed to notifications."); return; }
        const notifSub: notificationSubType = {
            type: "webpush",
            endpoint: session.endpoint!,
            keys: {
                auth: session.auth!,
                p256dh: session.p256dh!
            }
        };
        webpush.sendNotification(notifSub, JSON.stringify(data))
            .then((res: any) => {
                // console.log(res);
                resolve(true);
            })
            .catch((error: any) => {
                console.log("push failed for " + getUsernameByUserIndex(session.userIndex));
                resolve(false);
            });
    });
}
async function reloadUser(username: string): Promise<boolean> {
    reloadStatuses[username] = true;
    return true;
}
async function notifyUser(username: string, header: string, body: string): Promise<boolean> {
    return await pushUser(db.sessions[usernameToSessionId(username)], { type: "notification", data: { header, body } });
}
// #endregion

// #region express setup
const app: Application = express();
app.use(express.json());
const server: http.Server = http.createServer(app);
const serveStatic: ((app: Application, path: string, filePath: string)=> void) = (app: Application, path: string, filePath: string) => {
    app.get(path, (async function(req: Request, res: Response) {
        res.sendFile(__dirname + filePath, (err: Error) => {
            if (err == undefined) return;
            console.log("Couldnt find " + path + " file.", "\"" + err.name + "\": " + err.message);
            res.status(500).type("text").send("error 500, internal error");
        });
    }).bind(this));
};
const serveStaticAuthed: ((app: Application, path: string, filePath: string, redirect: boolean)=> void) = (app: Application, path: string, filePath: string, redirect: boolean) => {
    app.get(path, (async function(req: Request, res: Response) {
        if (!validateSession(req, res)) {
            if (redirect) res.redirect("/login.html");
            else res.status(401).send("<html><head><title>Unauthorized</title></head><body>Unauthorized</body></html>");
            return;
        }
        res.sendFile(__dirname + filePath, (err: Error) => {
            if (err == undefined) return;
            console.log("Couldnt find " + path + " file.", "\"" + err.name + "\": " + err.message);
            res.status(500).type("text").send("error 500, internal error");
        });
    }).bind(this));
};
const serverStaticSimple: ((path: string)=> void) = (path: string) => {
    serveStatic(app, "/" + path, "\\webpage\\" + path);
};
const serveStaticAuthedSimple: ((path: string, redirect: boolean)=> void) = (path: string, redirect: boolean) => {
    serveStaticAuthed(app, "/" + path, "\\webpage\\" + path, redirect);
};

serverStaticSimple("main.css");
serverStaticSimple("login.js");
serverStaticSimple("create.js");
serverStaticSimple("change.js");
serverStaticSimple("manifest.json");
serverStaticSimple("favicon.ico");
serverStaticSimple("favicon.png");
serverStaticSimple("deeptrust-logo.png");
serverStaticSimple("deeptrust-transition-wide.png");
serverStaticSimple("ShaTotpAesEcc.js");
serverStaticSimple("index.html");
serverStaticSimple("investorBrief.pdf");
serveStaticAuthedSimple("pwa.html", true);
serverStaticSimple("pwa.css");
serveStaticAuthedSimple("pwa.js", false);
serveStaticAuthedSimple("messages.js", false);
serveStaticAuthedSimple("notifications.js", false);
serveStaticAuthedSimple("service-worker.js", false);
// #endregion express setup

// #region login, create, and change
app.get("/login.html", async (req: Request, res: Response) => {
    // clear cookie if there is one, and clear their session data if session id was valid
    const cookies: {[key: string]: string} = getCookies(req);
    const id: string|undefined = cookies[sessionIdCookieName];
    if (id != undefined) {
        res.clearCookie(sessionIdCookieName);
        endSession(id);
    }
    res.sendFile(__dirname + "\\webpage\\login.html", (err: Error) => {
        if (err == undefined) return;
        console.log("Couldnt find /login.html file.", "\"" + err.name + "\": " + err.message);
        res.status(500).type("text").send("error 500, internal error");
    });
});
app.get("/tryLogin", async (req: Request, res: Response) => {
    const query: { [key: string]: (string|string[]|undefined) } = req.query as { [key: string]: (string|string[]|undefined) };
    if ((typeof query.email) !== "string") { res.redirect("/login.html"); return; }
    if ((typeof query.pass_hash) !== "string") { res.redirect("/login.html"); return; }
    if (query.email == "") { res.redirect("/login.html"); return; }
    if (query.pass_hash == "") { res.redirect("/login.html"); return; }
    if (query.pass_hash == "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855") { res.redirect("/login.html"); return; }// also cannot be sha256 of empty string
    const email: string = query.email as string;
    const pass_hash: string = query.pass_hash.toLowerCase() as string;
    const userIndex: number|undefined = userIndexByEmail[email.toLowerCase()];
    if (userIndex == undefined) { res.redirect("/login.html"); return; }
    if (getPassHashByUserIndex(userIndex) != pass_hash) { res.redirect("/login.html"); return; }
    // it is a valid login
    // create a session
    const sessionId = createSession(getUsernameByUserIndex(userIndex), (req.headers["x-forwarded-for"] || req.socket.remoteAddress) as string, ((req.headers["sec-ch-ua-platform"] as string|undefined) || "none"));
    res.cookie(sessionIdCookieName, sessionId, { maxAge: SESSION_LENGTH, httpOnly: false });
    res.cookie("isSubbed", "false", { maxAge: SESSION_LENGTH, httpOnly: false });
    res.redirect("/pwa.html");
});
app.get("/create.html", async (req: Request, res: Response) => {
    // clear cookie if there is one, and clear their session data if session id was valid
    const cookies: {[key: string]: string} = getCookies(req);
    const id: string|undefined = cookies[sessionIdCookieName];
    if (id != undefined) {
        res.clearCookie(sessionIdCookieName);
        endSession(id);
    }
    res.sendFile(__dirname + "\\webpage\\create.html", (err: Error) => {
        if (err == undefined) return;
        console.log("Couldnt find /create.html file.", "\"" + err.name + "\": " + err.message);
        res.status(500).type("text").send("error 500, internal error");
    });
});
app.get("/tryCreate", async (req: Request, res: Response) => {
    const query: { [key: string]: (string|string[]|undefined) } = req.query as { [key: string]: (string|string[]|undefined) };
    if ((typeof query.username) !== "string") { res.redirect("/create.html"); return; }// must be string
    if ((typeof query.email) !== "string") { res.redirect("/create.html"); return; }// must be string
    if ((typeof query.pass_hash) !== "string") { res.redirect("/create.html"); return; }// must be string
    if ((typeof query.c_pass_hash) !== "string") { res.redirect("/create.html"); return; }// must be string
    if ((typeof query.pass_len) !== "string") { res.redirect("/create.html"); return; }// must be string
    if (query.pass_len! !== parseInt(query.pass_len! as string).toString()) { res.redirect("/create.html"); return; }
    if (query.username!.length === 0) { res.redirect("/create.html"); return; }// cannot be empty string
    if (getUserIndexByUsername(query.username as string) !== undefined) { res.redirect("/create.html"); return; }// username is taken
    if (query.email!.length === 0) { res.redirect("/create.html"); return; }// cannot be empty string
    if (userIndexByEmail[query.email as string] !== undefined) { res.redirect("/create.html"); return; }// email is taken
    if (query.pass_hash!.length === 0) { res.redirect("/create.html"); return; }// cannot be empty string
    if (query.pass_hash! === "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855") { res.redirect("/create.html"); return; }// also cannot be sha256 of empty string
    if (query.c_pass_hash!.length === 0) { res.redirect("/create.html"); return; }
    if (query.c_pass_hash! === "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855") { res.redirect("/create.html"); return; }// also cannot be sha256 of empty string
    if (query.pass_hash! !== query.c_pass_hash!) { res.redirect("/create.html"); return; }// passwords must match
    if (parseInt(query.pass_len) < 4) { res.redirect("/create.html"); return; }// password must be at least 8 characters
    const username: string = query.username! as string;
    const email: string = (query.email! as string).toLowerCase();
    const pass_hash: string = query.pass_hash! as string;
    // details are valid, create user
    createUser(username, email, pass_hash);
    res.redirect("/login.html");
});
app.get("/change.html", async (req: Request, res: Response) => {
    // clear cookie if there is one, and clear their session data if session id was valid
    const cookies: {[key: string]: string} = getCookies(req);
    const id: string|undefined = cookies[sessionIdCookieName];
    if (id != undefined) {
        res.clearCookie(sessionIdCookieName);
        endSession(id);
    }
    res.sendFile(__dirname + "\\webpage\\change.html", (err: Error) => {
        if (err == undefined) return;
        console.log("Couldnt find /change.html file.", "\"" + err.name + "\": " + err.message);
        res.status(500).type("text").send("error 500, internal error");
    });
});
app.get("/tryChange", async (req: Request, res: Response) => {
    const query: { [key: string]: (string|string[]|undefined) } = req.query as { [key: string]: (string|string[]|undefined) };
    if ((typeof query.email) !== "string") { res.redirect("/change.html"); return; }// must be string
    if ((typeof query.o_pass_hash) !== "string") { res.redirect("/change.html"); return; }// must be string
    if ((typeof query.pass_hash) !== "string") { res.redirect("/change.html"); return; }// must be string
    if ((typeof query.c_pass_hash) !== "string") { res.redirect("/change.html"); return; }// must be string
    if ((typeof query.pass_len) !== "string") { res.redirect("/change.html"); return; }// must be string
    if (query.pass_len! !== parseInt(query.pass_len! as string).toString()) { res.redirect("/change.html"); return; }
    if (query.email!.length === 0) { res.redirect("/change.html"); return; }// cannot be empty string
    if (getUserIndexByEmail(query.email as string) === undefined) { res.redirect("/change.html"); return; }// email is invalid
    if (query.o_pass_hash!.length === 0) { res.redirect("/change.html"); return; }// cannot be empty string
    if (query.o_pass_hash! === "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855") { res.redirect("/create.html"); return; }// also cannot be sha256 of empty string
    if (query.pass_hash!.length === 0) { res.redirect("/change.html"); return; }// cannot be empty string
    if (query.pass_hash! === "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855") { res.redirect("/create.html"); return; }// also cannot be sha256 of empty string
    if (query.c_pass_hash!.length === 0) { res.redirect("/change.html"); return; }
    if (query.c_pass_hash! === "E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855") { res.redirect("/create.html"); return; }// also cannot be sha256 of empty string
    if (query.pass_hash! !== query.c_pass_hash!) { res.redirect("/change.html"); return; }// passwords must match
    if (parseInt(query.pass_len) < 4) { res.redirect("/change.html"); return; }// password must be at least 8 characters
    const email: string = query.email! as string;
    const index: number = getUserIndexByEmail(email);
    const o_pass_hash: string = query.o_pass_hash! as string;
    if (getPassHashByUserIndex(index) != o_pass_hash.toLowerCase()) { res.redirect("/change.html"); return; }
    // details are valid, change users password
    const pass_hash: string = (query.pass_hash! as string).toLowerCase();
    setPassHashByUserIndex(index, pass_hash);
    saveDb();
    res.redirect("/login.html");
});
// #endregion login, create, and change

app.post("/addFriend", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    if ((typeof req.body.email) !== "string") { res.json(false); return; }
    const cookies: {[key: string]: string} = getCookies(req);
    const username: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const userIndex: number = getUserIndexByUsername(username);

    const addedUserIndex = getUserIndexByEmail(req.body.email.toLowerCase());
    if (addedUserIndex == undefined) { res.json(false); return; }
    const addedUsername: string = getUsernameByUserIndex(addedUserIndex);

    createUserLink(userIndex, addedUserIndex);
    let addReciprocated: boolean = getAreFriends(userIndex, addedUserIndex);

    reloadUser(username);
    if (!addReciprocated) notifyUser(addedUsername, username + " added you!", "Add them back at " + getEmailByUserIndex(userIndex));
    else reloadUser(addedUsername);
    res.json(true);
});
app.post("/remove_friend", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    if ((typeof req.body.username) !== "string") { res.json(false); return; }
    const cookies: {[key: string]: string} = getCookies(req);
    const username: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const userIndex: number = getUserIndexByUsername(username);
    // const user: userType = users[userIndex];
    // if (req.body.email.toLowerCase() == user.email) { res.json(false); return; }

    const addedUserIndex = getUserIndexByUsername(req.body.username);
    if (addedUserIndex == undefined) { res.json(false); return; }
    // const addedUser: userType = users[addedUserIndex];
    // push the users username to the users friends list
    if (!removeUserLink(userIndex, addedUserIndex)) { res.json(false); return; }
    saveDb();
    reloadUser(username);
    reloadUser(req.body.username);
    res.json(true);
});

// #region seed transfer
const updates: {[user: string]: { type: string, data: { [key: string]: any } }[] } = {};
const reloadStatuses: {[user: string]: boolean} = {};
app.post("/seed_transfer_one", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    // requested for user
    const cookies: {[key: string]: string} = getCookies(req);
    const seedForUsername: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const seedForUserIndex: number = getUserIndexByUsername(seedForUsername);
    // requested from user
    if ((typeof req.body.from) !== "string") { res.json(false); return; }
    const seedFromUsername: string = req.body.from;
    const seedFromUserIndex: number = getUserIndexByUsername(seedFromUsername);
    if (seedFromUserIndex == undefined) { res.json(false); return; }
    // they must have both added each other
    if (!getAreFriends(seedFromUserIndex, seedForUserIndex)) { res.json(false); return; }
    // public seed must exist and have correct length
    if ((typeof req.body.public) !== "string") { res.json(false); return; }
    if (req.body.public.length !== 194) { res.json(false); return; }
    // request seed
    addUpdatesForUser(seedFromUsername, { type: "seed_one", data: { for: seedForUsername, public: req.body.public } });
    res.json(true);
});
app.post("/seed_transfer_two", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    // requested from user
    const cookies: {[seed: string]: string} = getCookies(req);
    const seedFromUsername: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const seedFromUserIndex: number = getUserIndexByUsername(seedFromUsername);
    // requested for user
    if ((typeof req.body.for) !== "string") { res.json(false); return; }
    const seedForUsername: string = req.body.for;
    const seedForUserIndex: number = getUserIndexByUsername(seedForUsername);
    if (seedForUserIndex == undefined) { res.json(false); return; }
    // they must have both added each other
    if (!getAreFriends(seedFromUserIndex, seedForUserIndex)) { res.json(false); return; }
    // totp seed must exist
    if ((typeof req.body.totpSeed) !== "string") { res.json(false); return; }
    // public seed must exist and have correct length
    if ((typeof req.body.public) !== "string") { res.json(false); return; }
    if (req.body.public.length !== 194) { res.json(false); return; }
    // send seed
    addUpdatesForUser(seedForUsername, { type: "seed_two", data: { from: seedFromUsername, totpSeed: req.body.totpSeed, public: req.body.public } });
    res.json(true);
});
app.post("/seed_transfer_three", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    // requested from user
    const cookies: {[seed: string]: string} = getCookies(req);
    const seedFromUsername: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const seedFromUserIndex: number = getUserIndexByUsername(seedFromUsername);
    // requested for user
    if ((typeof req.body.for) !== "string") { res.json(false); return; }
    const seedForUsername: string = req.body.for;
    const seedForUserIndex: number = getUserIndexByUsername(seedForUsername);
    if (seedForUserIndex == undefined) { res.json(false); return; }
    // they must have both added each other
    if (!getAreFriends(seedFromUserIndex, seedForUserIndex)) { res.json(false); return; }
    // totp seed must exist
    if ((typeof req.body.totpSeed) !== "string") { res.json(false); return; }
    // public seed must exist and have correct length
    if ((typeof req.body.public) !== "string") { res.json(false); return; }
    if (req.body.public.length !== 194) { res.json(false); return; }
    // send seed again
    addUpdatesForUser(seedForUsername, { type: "seed_three", data: { from: seedFromUsername, totpSeed: req.body.totpSeed, public: req.body.public } });
    res.json(true);
});
app.get("/get_updates", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    // requested from user
    const cookies: {[seed: string]: string} = getCookies(req);
    const username: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    res.json({ reload: (reloadStatuses[username] ?? true), updates: getUpdatesByUsername(username) });
    clearUpdatesForUser(username);
    reloadStatuses[username] = false;
});
// #endregion seed transfer

// #region messages
app.get("/messages/*", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    const cookies: {[key: string]: string} = getCookies(req);
    const username: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const userIndex: number = getUserIndexByUsername(username);
    const otherUsername: string = req.params[0];
    const otherUserIndex: number = getUserIndexByUsername(otherUsername);
    // const user: userType = users[userIndex];
    // they must have both added each other
    if (!getAreFriends(userIndex, otherUserIndex)) { res.status(401).send(""); return; }
    res.sendFile(__dirname + "\\webpage\\messages.html", (err: Error) => {
        if (err == undefined) return;
        console.log("Couldnt find /messages.html file.", "\"" + err.name + "\": " + err.message);
        res.status(500).type("text").send("error 500, internal error");
    });
});
app.post("/send_message_one", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).json(false);
        return;
    }
    const cookies: {[key: string]: string} = getCookies(req);
    const username: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const userIndex: number = getUserIndexByUsername(username);
    // validate data
    if (typeof req.body.to !== "string") { res.status(401).json(false); return; }
    const otherUsername: string = req.body.to;
    const otherUserIndex: number = getUserIndexByUsername(otherUsername);
    // they must have both added each other
    if (!getAreFriends(userIndex, otherUserIndex)) { res.status(401).send(""); return; }
    if (typeof req.body.EM !== "string") { res.status(401).json(false); return; }
    const time: number = (new Date()).getTime();
    const msgId: string = generateUUID();
    // create log
    createMSGlog(userIndex, otherUserIndex, req.body.EM);
    addUpdatesForUser(otherUsername, { type: "message_one", data: { msgId, from: username, EM: req.body.EM } });
    res.json(true);
});
app.post("/send_message_two", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).json(false);
        return;
    }
    const cookies: {[key: string]: string} = getCookies(req);
    const username: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const userIndex: number = getUserIndexByUsername(username);
    // validate data
    if (typeof req.body.from !== "string") { res.status(401).json(false); return; }
    const otherUsername: string = req.body.from;
    const otherUserIndex: number = getUserIndexByUsername(otherUsername);
    // they must have both added each other
    if (!getAreFriends(userIndex, otherUserIndex)) { res.status(401).send(""); return; }
    if (typeof req.body.HEM !== "string") { res.status(401).json(false); return; }
    if (typeof req.body.EHP !== "string") { res.status(401).json(false); return; }
    if (typeof req.body.msgId !== "string") { res.status(401).json(false); return; }
    // update log
    if (updateMSGlog1(req.body.msgId)) {
        addUpdatesForUser(otherUsername, { type: "message_two", data: { msgId: req.body.msgId, to: username, HEM: req.body.HEM, EHP: req.body.EHP } });
        res.json(true);
        return;
    }
    // finding log failed
    res.status(401).json(false);
});
app.post("/send_message_three", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).json(false);
        return;
    }
    const cookies: {[key: string]: string} = getCookies(req);
    const username: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const userIndex: number = getUserIndexByUsername(username);
    // validate data
    if (typeof req.body.to !== "string") { res.status(401).json(false); return; }
    const otherUsername: string = req.body.to;
    const otherUserIndex: number = getUserIndexByUsername(otherUsername);
    // they must have both added each other
    if (!getAreFriends(userIndex, otherUserIndex)) { res.status(401).send(""); return; }
    if (typeof req.body.HP !== "string") { res.status(401).json(false); return; }
    if (typeof req.body.msgId !== "string") { res.status(401).json(false); return; }
    // update log
    const output: [boolean, string] = updateMSGlog2(req.body.msgId, req.body.HP);
    if (output[0]) {
        addUpdatesForUser(otherUsername, { type: "message_three", data: { msgId: req.body.msgId, from: username, EM: output[1] } });
        res.json(true);
        return;
    }
    // finding log failed
    res.status(401).json(false);
});
app.post("/send_message_four", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).json(false);
        return;
    }
    const cookies: {[key: string]: string} = getCookies(req);
    const username: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const userIndex: number = getUserIndexByUsername(username);
    // validate data
    if (typeof req.body.from !== "string") { res.status(401).json(false); return; }
    const otherUsername: string = req.body.from;
    const otherUserIndex: number = getUserIndexByUsername(otherUsername);
    // const user: userType = users[userIndex];
    // they must have both added each other
    if (!getAreFriends(userIndex, otherUserIndex)) { res.status(401).send(""); return; }
    if (typeof req.body.P !== "string") { res.status(401).json(false); return; }
    if (typeof req.body.msgId !== "string") { res.status(401).json(false); return; }
    // update log
    if (updateMSGlog3(req.body.msgId, req.body.P)) {
        reloadUser(username);
        reloadUser(otherUsername);// tell "from" user to reload
        res.json(true);
        return;
    }
    // finding log failed
    res.status(401).json(false);
});
// #endregion messages

app.get("/getUserData", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    const cookies: {[key: string]: string} = getCookies(req);
    const username: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const userIndex: number = getUserIndexByUsername(username);
    const data: any = getUserData(userIndex);
    res.json({ name: username, index: userIndex, friends_list: data.friends_list, online_list: data.online_list, logs: data.relevantLogs, online: true });
});
app.post("/get_seeds_state", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    // requested from user
    const cookies: {[key: string]: string} = getCookies(req);
    const username: string = getUsernameBySessionId(cookies[sessionIdCookieName]);
    const userIndex: number = getUserIndexByUsername(username);
    
    if ((typeof req.body.map) !== "object") { res.json(false); return; }
    const entries: [ string, [ string, string ]][] = Object.entries(req.body.map);
    if (entries.length == 0) { res.json(false); return; }
    let returnValue: { [key: string]: [ number, number ]} = Object.fromEntries(entries.map(([ friendUsername, hashes ]: [ string, [ string, string ]]) => {
        const friendIndex: number = getUserIndexByUsername(friendUsername);
        if (friendIndex == undefined) return [ friendUsername, [ 0, 0 ] ];

        let areFriends: boolean = getAreFriends(userIndex, friendIndex);
        
        var inverseHashes: [ string, string, number, number ] = getSeedHashes(friendIndex, userIndex);
        let status1: number = 0;
        let status2: number = 0;
        let friendStatus1: number = 0;
        let friendStatus2: number = 0;
        if ((hashes[0].length !== 0) && (hashes[0] === inverseHashes[1])) {
            status1 = 2;
            friendStatus2 = 2;
        } else {
            if (hashes[0].length === 0) status1 = 0;
            else status1 = 1;
            if (inverseHashes[1].length === 0) friendStatus2 = 0;
            else friendStatus2 = 1;
        }
        if ((hashes[1].length !== 0) && (hashes[1] === inverseHashes[0])) {
            status2 = 2;
            friendStatus1 = 2;
        } else {
            if (hashes[1].length === 0) status2 = 0;
            else status2 = 1;
            if (inverseHashes[0].length === 0) friendStatus1 = 0;
            else friendStatus1 = 1;
        }
        setSeedHashes(userIndex, friendIndex, [ ...hashes, status1, status2 ]);
        setSeedHashes(friendIndex, userIndex, [ inverseHashes[0], inverseHashes[1], friendStatus1, friendStatus2 ]);
        if ((inverseHashes[2] != friendStatus1) || (inverseHashes[2] != friendStatus1))
            reloadUser(friendUsername);// if their statuses changed, reload them
        if (areFriends === true)
            return [ friendUsername, [ status1, status2 ] ];
        else
            return [ friendUsername, [ -1, -1 ] ];
    }));
    res.json(returnValue);
    saveDb();
});

// #region auth functions
app.post("/auth_start", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    // auth from user
    const fromSessionId: string = getCookies(req)[sessionIdCookieName];
    const authFromUsername: string = getUsernameBySessionId(fromSessionId);
    const authFromUserIndex: number = getUserIndexByUsername(authFromUsername);
    // const authFromUser: userType = users[authFromUserIndex];
    // auth to user
    if ((typeof req.body.to) !== "string") { res.json(false); return; }
    const authToUsername: string = req.body.to;
    const authToUserIndex: number = getUserIndexByUsername(authToUsername);
    if (authToUserIndex == undefined) { res.json(false); return; }
    // const authToUser: userType = users[authToUserIndex];
    // they must have both added each other
    if (!getAreFriends(authFromUserIndex, authToUserIndex)) { res.json(false); return; }
    // create log
    if (hasActiveAUTHlog(authFromUserIndex, authToUserIndex)) {
        // found log for those users already opened
        reloadUser(authFromUsername);
        res.json(false);
        return;
    }
    createAUTHlog(authFromUserIndex, authToUserIndex, getUserSessionIp(fromSessionId));
    res.json(true);
    reloadUser(authFromUsername);
    reloadUser(authToUsername);// tell "to" user to reload
});
app.post("/auth_from_user", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    // auth from user
    const toSessionId: string = getCookies(req)[sessionIdCookieName];
    const authToUsername: string = getUsernameBySessionId(toSessionId);
    const authToUserIndex: number = getUserIndexByUsername(authToUsername);
    // const authToUser: userType = users[authToUserIndex];
    // auth to user
    if ((typeof req.body.from) !== "string") { res.json(false); return; }
    const authFromUsername: string = req.body.from;
    const authFromUserIndex: number = getUserIndexByUsername(authFromUsername);
    if (authFromUserIndex == undefined) { res.json(false); return; }
    // const authFromUser: userType = users[authFromUserIndex];
    // they must have both added each other
    if (!getAreFriends(authFromUserIndex, authToUserIndex)) { res.json(false); return; }
    // find log
    if (updateAUTHlog1(authFromUserIndex, authToUserIndex, getUserSessionIp(toSessionId))) {
        res.json(true);
        reloadUser(authFromUsername);// tell "from" user to reload
        reloadUser(authToUsername);
        return;
    }
    // it failed for some reason
    reloadUser(authToUsername);
    res.json(false);
});
app.post("/auth_to_user", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    // auth from user
    const fromSessionId: string = getCookies(req)[sessionIdCookieName];
    const authFromUsername: string = getUsernameBySessionId(fromSessionId);
    const authFromUserIndex: number = getUserIndexByUsername(authFromUsername);
    // const authFromUser: userType = users[authFromUserIndex];
    // auth to user
    if ((typeof req.body.to) !== "string") { res.json(false); return; }
    const authToUsername: string = req.body.to;
    const authToUserIndex: number = getUserIndexByUsername(authToUsername);
    if (authToUserIndex == undefined) { res.json(false); return; }
    // const authToUser: userType = users[authToUserIndex];
    // they must have both added each other
    if (!getAreFriends(authFromUserIndex, authToUserIndex)) { res.json(false); return; }
    // modify log
    if (updateAUTHlog2(authFromUserIndex, authToUserIndex)) {
        res.json(true);
        reloadUser(authFromUsername);// tell "from" user to reload
        reloadUser(authToUsername);
        return;
    }
    // it failed for some reason
    reloadUser(authFromUsername);
    res.json(false);
});
// #endregion auth functions
app.post("/log_seed_change", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("");
        return;
    }
    if ((typeof req.body.ES) !== "string") { res.json(false); return; }
    if ((typeof req.body.seed_hash) !== "string") { res.json(false); return; }
    // requested from user
    const username: string = getUsernameBySessionId(getCookies(req)[sessionIdCookieName]);
    const userIndex: number = getUserIndexByUsername(username);
    createSClog(userIndex, req.body.ES, req.body.seed_hash);
    res.json(true);
    clearUpdatesForUser(username);
    reloadStatuses[username] = false;
});

app.post("/ping", async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        console.log("pong failed to validate");
        res.status(401).send("");
        return;
    }
    res.json(true);
});
app.post("/notif/subscribe", (async (req: Request, res: Response) => {
    if (!validateSession(req, res)) {
        res.status(401).send("<html><head><title>Unauthorized</title></head><body>Unauthorized</body></html>");
        return;
    }
    const { endpoint, keys } = req.body;
    // console.log(session.username + " subscribed.");
    if (
        ((typeof endpoint) !== "string")
        || ((typeof keys) !== "object")
        || ((typeof keys.auth) !== "string")
        || ((typeof keys.p256dh) !== "string")
    ) {
        res.status(401).send("<html><head><title>Unauthorized</title></head><body>Unauthorized</body></html>");
        return;
    }
    const cookies: {[key: string]: string} = getCookies(req);
    const sessionId = cookies[sessionIdCookieName];
    setSessionNotifs(sessionId, endpoint, keys.auth, keys.p256dh);
    res.clearCookie("isSubbed");
    res.json(true);
}).bind(this));

app.get("*", (req: Request, res: Response) => {
    res.redirect("/index.html");
});
server.listen(port, function() {
    console.clear();
    console.log("Server started.");
    console.log("Https server on https://deeptrust.me.");
    console.log("Http server on http://localhost:" + port + ".");
    setInterval(setOldSessionsInactive, 1500);
});