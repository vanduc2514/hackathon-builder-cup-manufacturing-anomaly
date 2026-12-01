locals {
  ar_sink_env = {
    APP_ENV   = "production"
    LOG_LEVEL = "INFO"
    CORS_ORIGINS = join(",", flatten([
      for site in [local.hosting_sites.ar] :
      ["https://${site}.web.app", "https://${site}.firebaseapp.com"]
    ]))
  }
}

resource "google_cloud_run_v2_service" "ar_sink" {
  name                = var.ar_sink_service_name
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false

  template {
    service_account                  = google_service_account.backend.email
    timeout                          = "3600s"
    max_instance_request_concurrency = 40
    execution_environment            = "EXECUTION_ENVIRONMENT_GEN2"
    session_affinity                 = true

    # Streams live in process memory, so pin to a single instance: publisher and
    # viewer clients can otherwise land on different instances and never meet.
    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }

    containers {
      image = var.bootstrap_image

      ports {
        container_port = 8080
      }

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }

      startup_probe {
        http_get {
          path = "/healthz"
          port = 8080
        }
        initial_delay_seconds = 3
        period_seconds        = 5
        failure_threshold     = 12
        timeout_seconds       = 3
      }

      liveness_probe {
        http_get {
          path = "/health"
          port = 8080
        }
        initial_delay_seconds = 8
        period_seconds        = 15
        failure_threshold     = 3
        timeout_seconds       = 5
      }

      dynamic "env" {
        for_each = local.ar_sink_env
        content {
          name  = env.key
          value = env.value
        }
      }
    }
  }

  lifecycle {
    ignore_changes = [
      template[0].containers[0].image,
      client,
      client_version,
    ]
  }

  depends_on = [
    time_sleep.apis_ready,
    google_project_iam_member.runtime,
  ]
}

resource "google_cloud_run_v2_service_iam_member" "ar_sink_public" {
  name     = google_cloud_run_v2_service.ar_sink.name
  location = google_cloud_run_v2_service.ar_sink.location
  role     = "roles/run.invoker"
  member   = "allUsers"
}
