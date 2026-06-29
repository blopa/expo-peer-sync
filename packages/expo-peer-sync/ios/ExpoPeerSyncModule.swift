import ExpoModulesCore
import Network

public class ExpoPeerSyncModule: Module, NetServiceDelegate, NetServiceBrowserDelegate {
  private var netService: NetService?
  private var serviceBrowser: NetServiceBrowser?
  private var listener: NWListener?
  private var connections: [String: NWConnection] = [:]
  private var discoveredServices: [NetService] = []

  public func definition() -> ModuleDefinition {
    Name("ExpoPeerSync")

    Events("deviceFound", "deviceLost", "messageReceived", "disconnected")

    AsyncFunction("startHosting") { (name: String, txtRecords: [String: String]) in
      let port = try startTCPListener()
      registerService(name: name, port: port, txtRecords: txtRecords)
    }

    Function("stopHosting") {
      netService?.stop()
      netService = nil
      listener?.cancel()
      listener = nil
      connections.values.forEach { $0.cancel() }
      connections.removeAll()
    }

    Function("startDiscovery") {
      serviceBrowser = NetServiceBrowser()
      serviceBrowser?.delegate = self
      serviceBrowser?.searchForServices(ofType: "_expo-peer-sync._tcp.", inDomain: "local.")
    }

    Function("stopDiscovery") {
      serviceBrowser?.stop()
      serviceBrowser = nil
    }

    AsyncFunction("connect") { (host: String, port: Int, promise: Promise) in
      connectTo(host: host, port: port, promise: promise)
    }

    Function("sendMessage") { (connectionId: String, message: String) in
      let connection = connections[connectionId]
      let data = (message + "\n").data(using: .utf8)
      connection?.send(content: data, completion: .contentProcessed({ error in
        if let error = error {
          print("Send error: \(error)")
        }
      }))
    }

    Function("disconnect") { (connectionId: String) in
      connections[connectionId]?.cancel()
      connections.removeValue(forKey: connectionId)
    }
  }

  // MARK: - mDNS Hosting

  private func registerService(name: String, port: Int32, txtRecords: [String: String]) {
    netService = NetService(domain: "local.", type: "_expo-peer-sync._tcp.", name: name, port: port)
    netService?.delegate = self
    let data = NetService.data(fromTXTRecord: txtRecords.mapValues { $0.data(using: .utf8)! })
    netService?.setTXTRecord(data)
    netService?.publish()
  }

  // MARK: - mDNS Discovery

  public func netServiceBrowser(_ browser: NetServiceBrowser, didFind service: NetService, moreComing: Bool) {
    discoveredServices.append(service)
    service.delegate = self
    service.resolve(withTimeout: 10.0)
  }

  public func netServiceBrowser(_ browser: NetServiceBrowser, didRemove service: NetService, moreComing: Bool) {
    if let index = discoveredServices.firstIndex(of: service) {
      discoveredServices.remove(at: index)
    }
    sendEvent("deviceLost", [
      "name": service.name
    ])
  }

  public func netServiceDidResolveAddress(_ sender: NetService) {
    guard let host = sender.hostName else { return }
    var txtDict: [String: String] = [:]
    if let data = sender.txtRecordData() {
      txtDict = NetService.dictionary(fromTXTRecord: data).mapValues { String(data: $0, encoding: .utf8) ?? "" }
    }

    sendEvent("deviceFound", [
      "name": sender.name,
      "host": host,
      "port": sender.port,
      "attributes": txtDict
    ])
  }

  // MARK: - TCP Transport

  private func startTCPListener() throws -> Int32 {
    let listener = try NWListener(using: .tcp)
    self.listener = listener

    listener.newConnectionHandler = { [weak self] newConnection in
      self?.handleNewConnection(newConnection)
    }

    listener.start(queue: .main)
    return Int32(listener.port?.rawValue ?? 0)
  }

  private func handleNewConnection(_ connection: NWConnection) {
    let connectionId = "\(connection.endpoint)"
    connections[connectionId] = connection
    connection.stateUpdateHandler = { state in
      switch state {
      case .ready:
        self.receiveMessages(on: connection, connectionId: connectionId)
      case .cancelled, .failed:
        self.connections.removeValue(forKey: connectionId)
        self.sendEvent("disconnected", ["connectionId": connectionId])
      default:
        break
      }
    }
    connection.start(queue: .main)
  }

  private func connectTo(host: String, port: Int, promise: Promise) {
    let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(host), port: NWEndpoint.Port(integerLiteral: UInt16(port)))
    let connection = NWConnection(to: endpoint, using: .tcp)
    let connectionId = "\(host):\(port)"
    connections[connectionId] = connection

    connection.stateUpdateHandler = { state in
      switch state {
      case .ready:
        promise.resolve(connectionId)
        self.receiveMessages(on: connection, connectionId: connectionId)
      case .failed(let error):
        promise.reject(ErrorCode.connectionFailed, error.localizedDescription)
      case .cancelled:
        self.connections.removeValue(forKey: connectionId)
        self.sendEvent("disconnected", ["connectionId": connectionId])
      default:
        break
      }
    }
    connection.start(queue: .main)
  }

  private var buffers: [String: Data] = [:]

  private func receiveMessages(on connection: NWConnection, connectionId: String) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
      if let data = data, !data.isEmpty {
        self?.processData(data, connectionId: connectionId)
      }
      if isComplete {
        connection.cancel()
      } else if error == nil {
        self?.receiveMessages(on: connection, connectionId: connectionId)
      }
    }
  }

  private func processData(_ data: Data, connectionId: String) {
    var currentBuffer = buffers[connectionId] ?? Data()
    currentBuffer.append(data)

    while let newlineIndex = currentBuffer.firstIndex(of: 0x0A) { // '\n'
      let lineData = currentBuffer.prefix(upTo: newlineIndex)
      if let message = String(data: lineData, encoding: .utf8) {
        sendEvent("messageReceived", [
          "message": message,
          "connectionId": connectionId
        ])
      }
      currentBuffer.removeSubrange(...newlineIndex)
    }
    buffers[connectionId] = currentBuffer
  }
}

enum ErrorCode: String, Enumerable {
  case connectionFailed
}
