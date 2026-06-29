package expo.modules.peersync.transport

import android.util.Log
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.PrintWriter
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

class TCPTransport(
    private val onMessageReceived: (String, String) -> Unit,
    private val onConnectionClosed: (String) -> Unit
) {
    private var serverSocket: ServerSocket? = null
    private var running = false
    private val connections = ConcurrentHashMap<String, Socket>()
    private val writers = ConcurrentHashMap<String, PrintWriter>()

    fun startServer(): Int {
        serverSocket = ServerSocket(0)
        val port = serverSocket!!.localPort
        running = true
        thread {
            while (running) {
                try {
                    val clientSocket = serverSocket?.accept()
                    clientSocket?.let { handleSocket(it) }
                } catch (e: Exception) {
                    if (running) Log.e("TCPTransport", "Error accepting connection", e)
                }
            }
        }
        return port
    }

    fun connect(host: String, port: Int): String {
        val latch = CountDownLatch(1)
        var connectionId: String? = null
        var error: Exception? = null

        thread {
            try {
                val socket = Socket(host, port)
                val id = "${socket.inetAddress.hostAddress}:${socket.port}"
                connectionId = id
                handleSocket(socket, id)
                latch.countDown()
            } catch (e: Exception) {
                error = e
                latch.countDown()
            }
        }

        if (!latch.await(10, TimeUnit.SECONDS)) {
            throw Exception("Connection timeout")
        }

        if (error != null) {
            throw error!!
        }

        return connectionId!!
    }

    private fun handleSocket(socket: Socket, id: String? = null) {
        val connectionId = id ?: "${socket.inetAddress.hostAddress}:${socket.port}"
        connections[connectionId] = socket
        val writer = PrintWriter(socket.getOutputStream(), true)
        writers[connectionId] = writer

        thread {
            try {
                val reader = BufferedReader(InputStreamReader(socket.getInputStream()))
                while (running && !socket.isClosed) {
                    val message = reader.readLine() ?: break
                    onMessageReceived(message, connectionId)
                }
            } catch (e: Exception) {
                Log.e("TCPTransport", "Error handling socket $connectionId", e)
            } finally {
                closeConnection(connectionId)
            }
        }
    }

    fun sendMessage(connectionId: String, message: String) {
        writers[connectionId]?.println(message)
    }

    fun closeConnection(connectionId: String) {
        connections[connectionId]?.close()
        connections.remove(connectionId)
        writers.remove(connectionId)
        onConnectionClosed(connectionId)
    }

    fun stopAll() {
        running = false
        serverSocket?.close()
        connections.keys.forEach { closeConnection(it) }
    }
}
