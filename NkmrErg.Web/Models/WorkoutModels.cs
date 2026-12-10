using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace NkmrErg.Web.Models
{
    public class FlexibleStringConverter : JsonConverter<string>
    {
        public override string? Read(ref Utf8JsonReader reader, Type typeToConvert, JsonSerializerOptions options)
        {
            return reader.TokenType switch
            {
                JsonTokenType.String => reader.GetString(),
                JsonTokenType.Number => reader.TryGetInt64(out var l)
                    ? l.ToString(CultureInfo.InvariantCulture)
                    : reader.GetDouble().ToString(CultureInfo.InvariantCulture),
                JsonTokenType.True => "true",
                JsonTokenType.False => "false",
                JsonTokenType.Null => null,
                _ => throw new JsonException($"Impossible de convertir {reader.TokenType} en string.")
            };
        }

        public override void Write(Utf8JsonWriter writer, string value, JsonSerializerOptions options)
        {
            writer.WriteStringValue(value);
        }
    }

    public class MyWhooshWorkout
    {
        [JsonConverter(typeof(FlexibleStringConverter))]
        public string Id { get; set; } = Guid.NewGuid().ToString();
        public string Name { get; set; } = "Sans titre";
        public string Description { get; set; } = "";
        public string Mode { get; set; } = "E_Ride";
        public int Time { get; set; }
        public int StepCount { get; set; }
        public double? IF { get; set; }
        public double? TSS { get; set; }
        public double? KJ { get; set; }
        public string AuthorName { get; set; } = "";

        [JsonPropertyName("WorkoutStepsArray")]
        public List<WorkoutStep> WorkoutStepsArray { get; set; } = new();

        [JsonIgnore]
        public string FormattedTotalTime => $"{Time / 60}m {Time % 60:D2}s";
    }

    public class WorkoutStep
    {
        public int Id { get; set; }
        public int IntervalId { get; set; }
        public string StepType { get; set; } = "E_Normal";
        public int Time { get; set; }
        public double Power { get; set; }
        public double StartPower { get; set; }
        public double EndPower { get; set; }
        public int Rpm { get; set; }
        public List<WorkoutMessage> WorkoutMessage { get; set; } = new();

        [JsonIgnore]
        public bool IsRamp => (StartPower > 0 || EndPower > 0) && Power == 0;

        public double GetTargetPowerRatio(int elapsedInStep)
        {
            if (IsRamp && Time > 0)
            {
                double progress = Math.Clamp((double)elapsedInStep / Time, 0.0, 1.0);
                return StartPower + (EndPower - StartPower) * progress;
            }
            return Power;
        }

        public string GetZoneName(double ratio)
        {
            if (ratio < 0.55) return "Z1 - Récupération";
            if (ratio < 0.75) return "Z2 - Endurance";
            if (ratio < 0.90) return "Z3 - Tempo";
            if (ratio < 1.05) return "Z4 - Seuil";
            if (ratio < 1.20) return "Z5 - VO2 Max";
            return "Z6 - Anaérobie";
        }

        public string GetZoneColor(double ratio)
        {
            if (ratio < 0.55) return "#AFBCC7"; // Z1 - Récupération (Gris MyWhoosh)
            if (ratio < 0.75) return "#1FAEE0"; // Z2 - Endurance (Bleu MyWhoosh)
            if (ratio < 0.90) return "#37BF7C"; // Z3 - Tempo (Vert MyWhoosh)
            if (ratio < 1.05) return "#F8B214"; // Z4 - Seuil (Jaune MyWhoosh)
            if (ratio < 1.20) return "#FF693C"; // Z5 - VO2 Max (Orange MyWhoosh)
            return "#CD0606"; // Z6 - Anaérobie (Rouge MyWhoosh)
        }
    }

    public class WorkoutMessage
    {
        public int Id { get; set; }
        public int Time { get; set; }
        public string Message { get; set; } = "";
    }

    public class VisualizerSettings
    {
        // "landscape3d" | "tron"
        public string Mode { get; set; } = "landscape3d";
        // "alpine" | "sunset" | "desert"
        public string Environment { get; set; } = "alpine";
        // "auto" | "eco" | "high"
        public string Quality { get; set; } = "auto";
        // "chase" | "firstperson"
        public string CameraMode { get; set; } = "chase";
    }
}
