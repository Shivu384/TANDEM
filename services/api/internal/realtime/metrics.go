package realtime

import "github.com/prometheus/client_golang/prometheus"

// Metrics holds Prometheus metrics for the realtime WebSocket server.
type Metrics struct {
	ActiveConnections          prometheus.Gauge
	ActiveRooms                prometheus.Gauge
	MessagesIn                 *prometheus.CounterVec
	MessagesOut                *prometheus.CounterVec
	BroadcastDuration          prometheus.Histogram
	DroppedUnauthorizedUpdates prometheus.Counter
	RateLimitedMessages        prometheus.Counter
	SlowClientDisconnects      prometheus.Counter
	RedisPublishDuration       prometheus.Histogram
	RedisReconnects            prometheus.Counter
	RedisErrors                prometheus.Counter
	RedisMessagesReceived      *prometheus.CounterVec
	DBDuration                 prometheus.Histogram
}

// NewMetrics constructs and registers realtime metrics on the provided registerer.
// If reg is nil, prometheus.DefaultRegisterer is used.
func NewMetrics(reg prometheus.Registerer) *Metrics {
	m := &Metrics{
		ActiveConnections: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "tandem_ws_active_connections",
			Help: "Current number of active WebSocket connections.",
		}),
		ActiveRooms: prometheus.NewGauge(prometheus.GaugeOpts{
			Name: "tandem_ws_active_rooms",
			Help: "Current number of active document rooms.",
		}),
		MessagesIn: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "tandem_ws_messages_in_total",
			Help: "Total inbound WebSocket messages by type.",
		}, []string{"type"}),
		MessagesOut: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "tandem_ws_messages_out_total",
			Help: "Total outbound WebSocket messages by type.",
		}, []string{"type"}),
		BroadcastDuration: prometheus.NewHistogram(prometheus.HistogramOpts{
			Name:    "tandem_ws_broadcast_duration_seconds",
			Help:    "Duration of broadcasting a message to a local room.",
			Buckets: prometheus.DefBuckets,
		}),
		DroppedUnauthorizedUpdates: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "tandem_ws_dropped_unauthorized_updates_total",
			Help: "Total document updates dropped due to insufficient role.",
		}),
		RateLimitedMessages: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "tandem_ws_rate_limited_messages_total",
			Help: "Total inbound WebSocket messages dropped by per-connection rate limit.",
		}),
		SlowClientDisconnects: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "tandem_ws_slow_client_disconnects_total",
			Help: "Total slow WebSocket clients disconnected due to full send buffer.",
		}),
		RedisPublishDuration: prometheus.NewHistogram(prometheus.HistogramOpts{
			Name:    "tandem_redis_publish_duration_seconds",
			Help:    "Duration of publishing a document event to Redis pub/sub.",
			Buckets: prometheus.DefBuckets,
		}),
		RedisReconnects: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "tandem_redis_reconnects_total",
			Help: "Total Redis pub/sub resubscribe attempts after disconnects.",
		}),
		RedisErrors: prometheus.NewCounter(prometheus.CounterOpts{
			Name: "tandem_redis_errors_total",
			Help: "Total Redis pub/sub publish or subscription errors.",
		}),
		RedisMessagesReceived: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "tandem_redis_messages_received_total",
			Help: "Total remote Redis pub/sub messages received by type.",
		}, []string{"type"}),
		DBDuration: prometheus.NewHistogram(prometheus.HistogramOpts{
			Name:    "tandem_db_duration_seconds",
			Help:    "Duration of realtime persistence DB operations.",
			Buckets: prometheus.DefBuckets,
		}),
	}
	if reg != nil {
		reg.MustRegister(
			m.ActiveConnections,
			m.ActiveRooms,
			m.MessagesIn,
			m.MessagesOut,
			m.BroadcastDuration,
			m.DroppedUnauthorizedUpdates,
			m.RateLimitedMessages,
			m.SlowClientDisconnects,
			m.RedisPublishDuration,
			m.RedisReconnects,
			m.RedisErrors,
			m.RedisMessagesReceived,
			m.DBDuration,
		)
	}
	return m
}
