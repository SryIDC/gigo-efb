// The part of vPilot's plugin interface that the bridge uses, written from its published
// documentation so the bridge can be compiled without vPilot. It has no behaviour and is
// never shipped: inside vPilot, the real RossCarlson.Vatsim.Vpilot.Plugins.dll is used.
using System;
using RossCarlson.Vatsim.Vpilot.Plugins.Events;

namespace RossCarlson.Vatsim.Vpilot.Plugins
{
    public interface IPlugin
    {
        string Name { get; }
        void Initialize(IBroker broker);
    }
    public interface IBroker
    {
        event EventHandler SessionEnded;
        event EventHandler<NetworkConnectedEventArgs> NetworkConnected;
        event EventHandler NetworkDisconnected;
        event EventHandler<PrivateMessageReceivedEventArgs> PrivateMessageReceived;
        event EventHandler<RadioMessageReceivedEventArgs> RadioMessageReceived;
        event EventHandler<BroadcastMessageReceivedEventArgs> BroadcastMessageReceived;
        event EventHandler<SelcalAlertReceivedEventArgs> SelcalAlertReceived;
        event EventHandler<ControllerAddedEventArgs> ControllerAdded;
        event EventHandler<ControllerDeletedEventArgs> ControllerDeleted;
        event EventHandler<ControllerFrequencyChangedEventArgs> ControllerFrequencyChanged;
        void SendPrivateMessage(string to, string message);
        void SendRadioMessage(string message);
        void PostDebugMessage(string message);
    }
}
namespace RossCarlson.Vatsim.Vpilot.Plugins.Events
{
    public class NetworkConnectedEventArgs : EventArgs { public string Callsign { get; set; } }
    public class PrivateMessageReceivedEventArgs : EventArgs { public string From { get; set; } public string Message { get; set; } }
    public class BroadcastMessageReceivedEventArgs : EventArgs { public string From { get; set; } public string Message { get; set; } }
    // Frequencies have no leading 1 and no decimal point: 123.725 is 23725.
    public class RadioMessageReceivedEventArgs : EventArgs { public int[] Frequencies { get; set; } public string From { get; set; } public string Message { get; set; } }
    public class SelcalAlertReceivedEventArgs : EventArgs { public int[] Frequencies { get; set; } public string From { get; set; } }
    public class ControllerAddedEventArgs : EventArgs { public string Callsign { get; set; } public int Frequency { get; set; } }
    public class ControllerDeletedEventArgs : EventArgs { public string Callsign { get; set; } }
    public class ControllerFrequencyChangedEventArgs : EventArgs { public string Callsign { get; set; } public int NewFrequency { get; set; } }
}
