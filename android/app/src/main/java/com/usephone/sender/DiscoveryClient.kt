package com.usephone.sender

import android.content.Context
import android.net.wifi.WifiManager
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.util.concurrent.atomic.AtomicBoolean

class DiscoveryClient(
    private val context: Context,
    private val onDiscovered: (List<PcTarget>) -> Unit
) {
    private val running = AtomicBoolean(false)
    private var thread: Thread? = null

    fun start() {
        if (!running.compareAndSet(false, true)) return
        thread = Thread({
            val found = LinkedHashMap<String, PcTarget>()
            var socket: DatagramSocket? = null
            try {
                socket = DatagramSocket()
                socket.broadcast = true
                socket.soTimeout = 600
                val probe = "USEPHONE_DISCOVER".toByteArray(Charsets.UTF_8)

                while (running.get()) {
                    try {
                        val bcastAddr = getBroadcastAddress()
                        socket.send(DatagramPacket(probe, probe.size, bcastAddr, Protocol.DEFAULT_UDP_PORT))
                        val globalBcast = InetAddress.getByName("255.255.255.255")
                        socket.send(DatagramPacket(probe, probe.size, globalBcast, Protocol.DEFAULT_UDP_PORT))
                    } catch (_: Exception) {}

                    val deadline = System.currentTimeMillis() + 900
                    val buf = ByteArray(1024)
                    while (running.get() && System.currentTimeMillis() < deadline) {
                        try {
                            val pkt = DatagramPacket(buf, buf.size)
                            socket.receive(pkt)
                            val txt = String(pkt.data, 0, pkt.length, Charsets.UTF_8)
                            val obj = JSONObject(txt)
                            if (obj.optString("service") == "usephone") {
                                val ip = pkt.address?.hostAddress ?: obj.optString("ip")
                                val target = PcTarget(
                                    host = obj.optString("host", ip),
                                    ip = ip,
                                    port = obj.optInt("port", Protocol.DEFAULT_TCP_PORT),
                                    code = obj.optString("code", "")
                                )
                                found[ip] = target
                                onDiscovered(found.values.toList())
                            }
                        } catch (_: Exception) {
                            break
                        }
                    }
                    Thread.sleep(500)
                }
            } catch (_: Exception) {
            } finally {
                try { socket?.close() } catch (_: Exception) {}
            }
        }, "usephone-discovery").apply { start() }
    }

    fun stop() {
        running.set(false)
        thread?.interrupt()
        thread = null
    }

    @Suppress("DEPRECATION")
    private fun getBroadcastAddress(): InetAddress {
        try {
            val wm = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val dhcp = wm?.dhcpInfo
            if (dhcp != null && dhcp.netmask != 0) {
                val bcast = (dhcp.ipAddress and dhcp.netmask) or dhcp.netmask.inv()
                val quads = ByteArray(4) { k -> ((bcast shr (k * 8)) and 0xFF).toByte() }
                return InetAddress.getByAddress(quads)
            }
        } catch (_: Exception) {}
        return InetAddress.getByName("255.255.255.255")
    }
}
