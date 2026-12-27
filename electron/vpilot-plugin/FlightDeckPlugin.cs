// vPilot side of the Flight EFB message bridge. It passes messages to the desktop app on this
// PC, and sends the replies typed there. Kept to C# 5 so that the compiler built into Windows
// can build it (scripts/build-vpilot-plugin.cjs).
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using RossCarlson.Vatsim.Vpilot.Plugins;
using RossCarlson.Vatsim.Vpilot.Plugins.Events;

[assembly: System.Reflection.AssemblyTitle("Flight EFB vPilot bridge")]
[assembly: System.Reflection.AssemblyVersion("2.0.0.0")]

namespace FlightDeck.VPilotPlugin
{
    public sealed class FlightDeckPlugin : IPlugin
    {
        private const int KeepMessages = 200, HelloSeconds = 15, RetrySeconds = 5;
        private readonly object gate = new object();
        private readonly LinkedList<Item> waiting = new LinkedList<Item>();
        private readonly AutoResetEvent wake = new AutoResetEvent(false);
        private IBroker broker;
        private SynchronizationContext vpilotThread;
        private string configPath, endpoint = "http://127.0.0.1:38741", token = "", callsign = "";
        private DateTime configTime = DateTime.MinValue;
        private volatile bool connected, ended;
        private bool reachable = true;

        private sealed class Item { public string Json; public bool Important; }

        public string Name { get { return "Flight EFB bridge 2.0"; } }

        public void Initialize(IBroker b)
        {
            broker = b;
            vpilotThread = SynchronizationContext.Current;
            configPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "FLIGHTDECK", "vpilot-bridge.ini");
            // Each on its own, so that a change to one event in a later vPilot cannot stop the others.
            Try("connect", delegate { broker.NetworkConnected += OnConnected; });
            Try("disconnect", delegate { broker.NetworkDisconnected += OnDisconnected; });
            Try("close", delegate { broker.SessionEnded += OnSessionEnded; });
            Try("private messages", delegate { broker.PrivateMessageReceived += OnPrivate; });
            Try("radio messages", delegate { broker.RadioMessageReceived += OnRadio; });
            Try("broadcasts", delegate { broker.BroadcastMessageReceived += OnBroadcast; });
            Try("SELCAL", delegate { broker.SelcalAlertReceived += OnSelcal; });
            Try("controllers", delegate { broker.ControllerAdded += OnControllerAdded; });
            Try("controllers leaving", delegate { broker.ControllerDeleted += OnControllerDeleted; });
            Try("controller frequencies", delegate { broker.ControllerFrequencyChanged += OnControllerFrequency; });
            StartThread(SendLoop, "Flight EFB send");
            StartThread(ReplyLoop, "Flight EFB replies");
            Log("loaded.");
        }

        private static void StartThread(ThreadStart work, string name)
        {
            Thread thread = new Thread(work);
            thread.IsBackground = true; thread.Name = name; thread.Start();
        }
        private void Try(string what, Action subscribe)
        {
            try { subscribe(); }
            catch (Exception e) { Log("cannot follow " + what + ": " + e.Message); }
        }
        private void Log(string text)
        {
            try { broker.PostDebugMessage("Flight EFB bridge: " + text); } catch (Exception) { }
        }

        // ---------- from vPilot ----------
        private void OnConnected(object s, NetworkConnectedEventArgs e) { callsign = e.Callsign ?? ""; connected = true; Status(); }
        private void OnDisconnected(object s, EventArgs e) { connected = false; Status(); }
        private void OnSessionEnded(object s, EventArgs e)
        {
            connected = false; ended = true; wake.Set();
            try { if (ReadConfig()) Request("POST", "/message", StatusJson(), 500); } catch (Exception) { }
        }
        private void OnPrivate(object s, PrivateMessageReceivedEventArgs e) { Queue("private", e.Message, e.From, "", true); }
        private void OnRadio(object s, RadioMessageReceivedEventArgs e) { Queue("radio", e.Message, e.From, Frequencies(e.Frequencies), true); }
        private void OnBroadcast(object s, BroadcastMessageReceivedEventArgs e) { Queue("broadcast", e.Message, e.From, "", true); }
        private void OnSelcal(object s, SelcalAlertReceivedEventArgs e) { Queue("selcal", "SELCAL alert", e.From, Frequencies(e.Frequencies), true); }
        private void OnControllerAdded(object s, ControllerAddedEventArgs e) { Queue("controller", "Online", e.Callsign, Frequency(e.Frequency), false); }
        private void OnControllerDeleted(object s, ControllerDeletedEventArgs e) { Queue("controller", "Offline", e.Callsign, "", false); }
        private void OnControllerFrequency(object s, ControllerFrequencyChangedEventArgs e) { Queue("controller", "Changed frequency", e.Callsign, Frequency(e.NewFrequency), false); }

        /// <summary>vPilot writes 123.725 as 23725.</summary>
        private static string Frequency(int f)
        {
            if (f <= 0) return "";
            if (f < 100000) f += 100000;
            return (f / 1000.0).ToString("000.000", CultureInfo.InvariantCulture);
        }
        private static string Frequencies(int[] list)
        {
            if (list == null) return "";
            List<string> names = new List<string>();
            foreach (int f in list) { string name = Frequency(f); if (name != "" && !names.Contains(name)) names.Add(name); }
            return String.Join(", ", names.ToArray());
        }

        // ---------- to the app ----------
        private void Queue(string type, string message, string from, string frequency, bool important)
        {
            string json = "{\"type\":" + Quote(type) + ",\"from\":" + Quote(from) + ",\"to\":" + Quote(callsign) + ",\"frequency\":" + Quote(frequency)
                + ",\"message\":" + Quote(message) + ",\"timestamp\":" + Quote(DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture)) + "}";
            Add(new Item { Json = json, Important = important });
        }
        private string StatusJson()
        {
            return "{\"type\":\"status\",\"connected\":" + (connected ? "true" : "false") + ",\"from\":" + Quote(callsign) + ",\"message\":\"status\",\"closing\":" + (ended ? "true" : "false") + "}";
        }
        private void Status() { Add(new Item { Json = null, Important = true }); }
        private void Add(Item item)
        {
            lock (gate)
            {
                waiting.AddLast(item);
                // With the app closed, keep the messages that matter and let controller notices go first.
                while (waiting.Count > KeepMessages)
                {
                    LinkedListNode<Item> old = waiting.First;
                    while (old != null && old.Value.Important) old = old.Next;
                    waiting.Remove(old ?? waiting.First);
                }
            }
            wake.Set();
        }
        /// <summary>One thread sends everything, in order. A message stays queued until the app has it.</summary>
        private void SendLoop()
        {
            DateTime hello = DateTime.MinValue;
            while (!ended)
            {
                LinkedListNode<Item> next;
                lock (gate) next = waiting.First;
                bool sayHello = (DateTime.UtcNow - hello).TotalSeconds >= HelloSeconds;
                if (next == null && !sayHello) { wake.WaitOne(1000); continue; }
                bool sent = false;
                try
                {
                    if (ReadConfig())
                    {
                        // Hello first: it tells an app that was opened after vPilot what the state is.
                        if (sayHello || next == null || next.Value.Json == null) { Request("POST", "/message", StatusJson(), 3000); hello = DateTime.UtcNow; }
                        if (next != null && next.Value.Json != null) Request("POST", "/message", next.Value.Json, 3000);
                        sent = true;
                    }
                    else Reachable(false, "open Flight EFB and start its vPilot bridge once");
                }
                catch (WebException e)
                {
                    HttpWebResponse answer = e.Response as HttpWebResponse;
                    // A message the app refuses would block all the others behind it.
                    if (answer != null && answer.StatusCode == HttpStatusCode.BadRequest) sent = true;
                    else Reachable(false, answer != null && answer.StatusCode == HttpStatusCode.Unauthorized ? "the app refused the token" : "the app is not open or its bridge is off");
                    if (answer != null) answer.Close();
                }
                catch (Exception e) { Reachable(false, e.Message); }
                if (sent) { Reachable(true, ""); if (next != null) lock (gate) { if (next.List != null) waiting.Remove(next); } }
                else for (int i = 0; i < RetrySeconds * 4 && !ended; i++) Thread.Sleep(250);
            }
        }
        /// <summary>Notes a change once, instead of filling vPilot's debug window.</summary>
        private void Reachable(bool now, string why)
        {
            if (now == reachable) return;
            reachable = now;
            Log(now ? "connected to the app." : "waiting, " + why + ". Messages are kept until then.");
        }

        // ---------- replies typed in the app ----------
        private void ReplyLoop()
        {
            while (!ended)
            {
                try
                {
                    if (!ReadConfig()) { Thread.Sleep(2000); continue; }
                    // The app answers when there is something to send, or after about 20 seconds.
                    string text = Request("GET", "/outbox", null, 30000);
                    foreach (string line in text.Split('\n')) if (line.Length > 0) Send(line.Split('\t'));
                }
                catch (Exception) { for (int i = 0; i < 12 && !ended; i++) Thread.Sleep(250); }
            }
        }
        /// <summary>A line is: id, "radio" or "private", recipient, text in base 64.</summary>
        private void Send(string[] parts)
        {
            if (parts.Length != 4) return;
            string error = "";
            try
            {
                string text = Encoding.UTF8.GetString(Convert.FromBase64String(parts[3]));
                Exception failed = null;
                SendOrPostCallback send = delegate
                {
                    try { if (parts[1] == "radio") broker.SendRadioMessage(text); else broker.SendPrivateMessage(parts[2], text); }
                    catch (Exception e) { failed = e; }
                };
                if (vpilotThread != null) vpilotThread.Send(send, null); else send(null);
                if (failed != null) error = Explain(failed);
            }
            catch (Exception e) { error = e.Message; }
            try { Request("POST", "/sent", "{\"id\":" + Quote(parts[0]) + ",\"error\":" + Quote(error) + "}", 3000); } catch (Exception) { }
        }
        private static string Explain(Exception e)
        {
            string kind = e.GetType().Name;
            if (kind == "NotConnectedException") return "vPilot is not connected to VATSIM.";
            if (kind == "NotTransmittingException") return "No COM radio is set to transmit, or the avionics are off.";
            return e.Message;
        }

        // ---------- plumbing ----------
        /// <summary>Reads the settings again whenever the app has written them, so vPilot need not restart.</summary>
        private bool ReadConfig()
        {
            lock (configPath)
            {
                if (!File.Exists(configPath)) { token = ""; return false; }
                DateTime time = File.GetLastWriteTimeUtc(configPath);
                if (time != configTime)
                {
                    foreach (string line in File.ReadAllLines(configPath))
                    {
                        int at = line.IndexOf('=');
                        if (at < 1) continue;
                        string key = line.Substring(0, at).Trim().ToLowerInvariant(), value = line.Substring(at + 1).Trim();
                        if (key == "token") token = value;
                        // Only this PC, whatever the file says: private messages must not leave it.
                        Uri uri;
                        if (key == "endpoint" && Uri.TryCreate(value, UriKind.Absolute, out uri) && uri.IsLoopback && uri.Scheme == "http") endpoint = "http://127.0.0.1:" + uri.Port;
                    }
                    configTime = time;
                }
                return token.Length > 0 && !token.StartsWith("PASTE_");
            }
        }
        private string Request(string method, string path, string json, int timeout)
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(endpoint + path);
            request.Method = method; request.Proxy = null; request.Timeout = timeout; request.ReadWriteTimeout = timeout; request.KeepAlive = false;
            request.ServicePoint.Expect100Continue = false; request.ServicePoint.ConnectionLimit = 8;
            request.Headers["X-FlightDeck-Token"] = token;
            if (json != null)
            {
                byte[] body = Encoding.UTF8.GetBytes(json);
                request.ContentType = "application/json"; request.ContentLength = body.Length;
                using (Stream stream = request.GetRequestStream()) stream.Write(body, 0, body.Length);
            }
            using (WebResponse response = request.GetResponse())
            using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8)) return reader.ReadToEnd();
        }
        private static string Quote(string text)
        {
            StringBuilder o = new StringBuilder("\"");
            foreach (char c in text ?? "")
            {
                if (c == '"' || c == '\\') o.Append('\\').Append(c);
                else if (c == '\n') o.Append("\\n");
                else if (c < ' ') o.Append("\\u").Append(((int)c).ToString("x4"));
                else o.Append(c);
            }
            return o.Append('"').ToString();
        }
    }
}
