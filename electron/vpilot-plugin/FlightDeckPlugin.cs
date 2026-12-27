using System;
using System.IO;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using System.Reflection;
using RossCarlson.Vatsim.Vpilot.Plugins;
using RossCarlson.Vatsim.Vpilot.Plugins.Events;

namespace FlightDeck.VPilotPlugin
{
    public sealed class FlightDeckPlugin : IPlugin
    {
        public string Name => "FLIGHTDECK vPilot Bridge";
        private IBroker broker;
        private static readonly HttpClient http = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
        private string endpoint = "http://127.0.0.1:38741/message";
        private string token = "";
        private string callsign = "";
        private string configPath;

        public void Initialize(IBroker b)
        {
            broker = b;
            configPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "FLIGHTDECK", "vpilot-bridge.ini");
            LoadConfig();
            broker.NetworkConnected += OnConnected;
            broker.NetworkDisconnected += OnDisconnected;
            broker.SessionEnded += OnDisconnected;
            broker.PrivateMessageReceived += OnPrivate;
            broker.RadioMessageReceived += OnRadio;
            broker.BroadcastMessageReceived += OnBroadcast;
            broker.SelcalAlertReceived += OnSelcal;
            broker.ControllerAdded += OnControllerAdded;
            broker.ControllerDeleted += OnControllerDeleted;
            broker.ControllerFrequencyChanged += OnControllerFrequencyChanged;
            broker.PostDebugMessage(Name + " loaded. Bridge endpoint: " + endpoint);
            if (String.IsNullOrWhiteSpace(token)) broker.PostDebugMessage("FLIGHTDECK bridge token missing. Set token in %AppData%\\FLIGHTDECK\\vpilot-bridge.ini");
        }

        private void LoadConfig()
        {
            try {
                if (!File.Exists(configPath)) {
                    Directory.CreateDirectory(Path.GetDirectoryName(configPath));
                    File.WriteAllText(configPath, "endpoint=http://127.0.0.1:38741/message\r\ntoken=PASTE_TOKEN_FROM_FLIGHTDECK\r\n");
                }
                foreach (var line in File.ReadAllLines(configPath)) {
                    var p=line.Split(new[]{'='},2); if(p.Length!=2)continue;
                    if(p[0].Trim().Equals("endpoint",StringComparison.OrdinalIgnoreCase)) endpoint=p[1].Trim();
                    if(p[0].Trim().Equals("token",StringComparison.OrdinalIgnoreCase)) token=p[1].Trim();
                }
            } catch(Exception ex) { broker?.PostDebugMessage(Name+" config error: "+ex.Message); }
        }
        private void OnConnected(object s, NetworkConnectedEventArgs e) { callsign=e.Callsign??""; Post("status","vPilot connected",callsign,"",null); }
        private void OnDisconnected(object s, EventArgs e) { Post("status","vPilot disconnected",callsign,"",null); callsign=""; }
        private void OnPrivate(object s, PrivateMessageReceivedEventArgs e) { Post("private",e.Message,e.From,"",null); }
        private void OnRadio(object s, RadioMessageReceivedEventArgs e) { Post("radio",e.Message,e.From,"",e.Frequencies); }
        private void OnBroadcast(object s, BroadcastMessageReceivedEventArgs e) { Post("broadcast",e.Message,e.From,"",null); }
        private void OnSelcal(object s, SelcalAlertReceivedEventArgs e) { Post("selcal","SELCAL alert",e.From,"",e.Frequencies); }
        private void OnControllerAdded(object s, ControllerAddedEventArgs e) { Post("controller","Controller online: "+e.Callsign,e.Callsign,Freq(e.Frequency),null); }
        private void OnControllerDeleted(object s, ControllerDeletedEventArgs e) { Post("controller","Controller offline: "+e.Callsign,e.Callsign,"",null); }
        private void OnControllerFrequencyChanged(object s, ControllerFrequencyChangedEventArgs e) { Post("controller","Controller frequency changed: "+e.Callsign,e.Callsign,Freq(e.NewFrequency),null); }
        // vPilot may leave out the leading 1 of an airband frequency (22800 for 122.800).
        private string Freq(int f) { if(f<100000)f+=100000; return (f/1000.0).ToString("000.000",System.Globalization.CultureInfo.InvariantCulture); }
        private void Post(string type,string message,string from,string frequency,int[] frequencies)
        {
            if(String.IsNullOrWhiteSpace(token)||token.StartsWith("PASTE_"))return;
            string freq=frequency;
            if(frequencies!=null&&frequencies.Length>0)freq=Freq(frequencies[0]);
            var json="{\"type\":"+Q(type)+",\"from\":"+Q(from)+",\"to\":"+Q(callsign)+",\"frequency\":"+Q(freq)+",\"message\":"+Q(message)+",\"timestamp\":"+Q(DateTime.UtcNow.ToString("o"))+"}";
            Task.Run(async()=>{try{using(var req=new HttpRequestMessage(HttpMethod.Post,endpoint)){req.Headers.Add("X-FlightDeck-Token",token);req.Content=new StringContent(json,Encoding.UTF8,"application/json");using(var res=await http.SendAsync(req).ConfigureAwait(false)){if(!res.IsSuccessStatusCode)broker?.PostDebugMessage(Name+" bridge HTTP "+(int)res.StatusCode);}}}catch(Exception ex){broker?.PostDebugMessage(Name+" bridge unavailable: "+ex.Message);}});
        }
        private string Q(string s){if(s==null)s="";return "\""+s.Replace("\\","\\\\").Replace("\"","\\\"").Replace("\r","").Replace("\n","\\n").Replace("\t","\\t")+"\"";}
    }
}