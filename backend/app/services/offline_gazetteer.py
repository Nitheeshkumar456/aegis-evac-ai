from typing import List
from app.models import LocationResult

# Built-in offline gazetteer covering major global cities, capitals, and counties
OFFLINE_CITIES = [
    ("San Francisco", "San Francisco, California, USA", 37.7749, -122.4194, "United States", "California"),
    ("Los Angeles County", "Los Angeles County, California, USA", 34.0522, -118.2437, "United States", "California"),
    ("New York", "New York City, New York, USA", 40.7128, -74.0060, "United States", "New York"),
    ("Miami-Dade County", "Miami-Dade County, Florida, USA", 25.7617, -80.1918, "United States", "Florida"),
    ("Houston", "Houston, Harris County, Texas, USA", 29.7604, -95.3698, "United States", "Texas"),
    ("Chicago", "Chicago, Cook County, Illinois, USA", 41.8781, -87.6298, "United States", "Illinois"),
    ("Seattle", "Seattle, King County, Washington, USA", 47.6062, -122.3321, "United States", "Washington"),
    ("Denver", "Denver, Colorado, USA", 39.7392, -104.9903, "United States", "Colorado"),
    ("Phoenix", "Phoenix, Maricopa County, Arizona, USA", 33.4484, -112.0740, "United States", "Arizona"),
    ("Toronto", "Toronto, Ontario, Canada", 43.6532, -79.3832, "Canada", "Ontario"),
    ("Vancouver", "Vancouver, British Columbia, Canada", 49.2827, -123.1207, "Canada", "British Columbia"),
    ("Mexico City", "Mexico City, CDMX, Mexico", 19.4326, -99.1332, "Mexico", "CDMX"),
    ("Sao Paulo", "São Paulo, Brazil", -23.5505, -46.6333, "Brazil", "São Paulo"),
    ("Rio de Janeiro", "Rio de Janeiro, Brazil", -22.9068, -43.1729, "Brazil", "Rio de Janeiro"),
    ("Buenos Aires", "Buenos Aires, Argentina", -34.6037, -58.3816, "Argentina", "Buenos Aires"),
    ("Santiago", "Santiago, Chile", -33.4489, -70.6693, "Chile", "Santiago"),
    ("Bogota", "Bogotá, Colombia", 4.7110, -74.0721, "Colombia", "Cundinamarca"),
    ("Lima", "Lima, Peru", -12.0464, -77.0428, "Peru", "Lima"),
    ("London", "London, Greater London, United Kingdom", 51.5074, -0.1278, "United Kingdom", "England"),
    ("Manchester", "Manchester, Greater Manchester, United Kingdom", 53.4808, -2.2426, "United Kingdom", "England"),
    ("Paris", "Paris, Île-de-France, France", 48.8566, 2.3522, "France", "Île-de-France"),
    ("Berlin", "Berlin, Germany", 52.5200, 13.4050, "Germany", "Berlin"),
    ("Munich", "Munich, Bavaria, Germany", 48.1351, 11.5820, "Germany", "Bavaria"),
    ("Madrid", "Madrid, Spain", 40.4168, -3.7038, "Spain", "Madrid"),
    ("Rome", "Rome, Lazio, Italy", 41.9028, 12.4964, "Italy", "Lazio"),
    ("Athens", "Athens, Attica, Greece", 37.9838, 23.7275, "Greece", "Attica"),
    ("Istanbul", "Istanbul, Turkey", 41.0082, 28.9784, "Turkey", "Istanbul"),
    ("Amsterdam", "Amsterdam, North Holland, Netherlands", 52.3676, 4.9041, "Netherlands", "North Holland"),
    ("Zurich", "Zurich, Switzerland", 47.3769, 8.5417, "Switzerland", "Zurich"),
    ("Stockholm", "Stockholm, Sweden", 59.3293, 18.0686, "Sweden", "Stockholm"),
    ("Cairo", "Cairo, Egypt", 30.0444, 31.2357, "Egypt", "Cairo"),
    ("Nairobi", "Nairobi, Kenya", -1.2921, 36.8219, "Kenya", "Nairobi"),
    ("Lagos", "Lagos, Nigeria", 6.5244, 3.3792, "Nigeria", "Lagos"),
    ("Johannesburg", "Johannesburg, Gauteng, South Africa", -26.2041, 28.0473, "South Africa", "Gauteng"),
    ("Cape Town", "Cape Town, Western Cape, South Africa", -33.9249, 18.4241, "South Africa", "Western Cape"),
    ("Dubai", "Dubai, United Arab Emirates", 25.2048, 55.2708, "UAE", "Dubai"),
    ("Riyadh", "Riyadh, Saudi Arabia", 24.7136, 46.6753, "Saudi Arabia", "Riyadh"),
    ("Mumbai", "Mumbai, Maharashtra, India", 19.0760, 72.8777, "India", "Maharashtra"),
    ("Delhi", "New Delhi, Delhi, India", 28.6139, 77.2090, "India", "Delhi"),
    ("Bengaluru", "Bengaluru, Karnataka, India", 12.9716, 77.5946, "India", "Karnataka"),
    ("Chennai", "Chennai, Tamil Nadu, India", 13.0827, 80.2707, "India", "Tamil Nadu"),
    ("Hyderabad", "Hyderabad, Telangana, India", 17.3850, 78.4867, "India", "Telangana"),
    ("Kolkata", "Kolkata, West Bengal, India", 22.5726, 88.3639, "India", "West Bengal"),
    ("Dhaka", "Dhaka, Bangladesh", 23.8103, 90.4125, "Bangladesh", "Dhaka"),
    ("Bangkok", "Bangkok, Thailand", 13.7563, 100.5018, "Thailand", "Bangkok"),
    ("Singapore", "Singapore", 1.3521, 103.8198, "Singapore", "Singapore"),
    ("Jakarta", "Jakarta, Indonesia", -6.2088, 106.8456, "Indonesia", "Jakarta"),
    ("Manila", "Manila, Metro Manila, Philippines", 14.5995, 120.9842, "Philippines", "Metro Manila"),
    ("Tokyo", "Tokyo, Japan", 35.6762, 139.6503, "Japan", "Tokyo"),
    ("Osaka", "Osaka, Japan", 34.6937, 135.5023, "Japan", "Osaka"),
    ("Seoul", "Seoul, South Korea", 37.5665, 126.9780, "South Korea", "Seoul"),
    ("Beijing", "Beijing, China", 39.9042, 116.4074, "China", "Beijing"),
    ("Shanghai", "Shanghai, China", 31.2304, 121.4737, "China", "Shanghai"),
    ("Hong Kong", "Hong Kong", 22.3193, 114.1694, "China", "Hong Kong"),
    ("Taipei", "Taipei, Taiwan", 25.0330, 121.5654, "Taiwan", "Taipei"),
    ("Sydney", "Sydney, New South Wales, Australia", -33.8688, 151.2093, "Australia", "New South Wales"),
    ("Melbourne", "Melbourne, Victoria, Australia", -37.8136, 144.9631, "Australia", "Victoria"),
    ("Auckland", "Auckland, New Zealand", -36.8485, 174.7633, "New Zealand", "Auckland"),
    ("Honolulu", "Honolulu, Hawaii, USA", 21.3069, -157.8583, "United States", "Hawaii"),
    ("Anchorage", "Anchorage, Alaska, USA", 61.2181, -149.9003, "United States", "Alaska"),
]


def search_offline_gazetteer(query: str, limit: int = 7) -> List[LocationResult]:
    q = query.strip().lower()
    if not q:
        return []
    matches: List[LocationResult] = []
    for name, display, lat, lon, country, region in OFFLINE_CITIES:
        if q in name.lower() or q in display.lower() or q in country.lower() or q in region.lower():
            matches.append(
                LocationResult(
                    name=name,
                    display_name=f"{display} (Offline Gazetteer)",
                    lat=lat,
                    lon=lon,
                    country=country,
                    region=region,
                    type="city",
                )
            )
            if len(matches) >= limit:
                break
    return matches

